import { AppSyncAccessKey } from "src/resources/appsync";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./app-sync-access-key.example";

describeE2e("AppSyncAccessKey", () => {
  testLifecycle(AppSyncAccessKey, runPrefix, example);
});
