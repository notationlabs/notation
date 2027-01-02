import { TopicPermission } from "src/resources/sns";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./topic-permission.example";

describeE2e("TopicPermission", () => {
  testLifecycle(TopicPermission, runPrefix, example);
});
