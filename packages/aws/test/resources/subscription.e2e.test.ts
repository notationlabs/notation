import { Subscription } from "src/resources/sns/subscription";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./subscription.example";

describeE2e("Subscription", () => {
  testLifecycle(Subscription, runPrefix, example);
});
