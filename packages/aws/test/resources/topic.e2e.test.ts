import { Topic } from "src/resources/sns/topic";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./topic.example";

describeE2e("Topic", () => {
  testLifecycle(Topic, runPrefix, example);
});
