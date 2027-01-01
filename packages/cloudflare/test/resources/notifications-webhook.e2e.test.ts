import { NotificationsWebhook } from "src/resources/notifications";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./notifications-webhook.example";

describeE2e("NotificationsWebhook", () => {
  testLifecycle(NotificationsWebhook, runPrefix, example);
});
