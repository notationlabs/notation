import { ECRLifecyclePolicy } from "src/resources/ecr";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ecr-lifecycle-policy.example";

describeE2e("ECRLifecyclePolicy", () => {
  testLifecycle(ECRLifecyclePolicy, runPrefix, example);
});
