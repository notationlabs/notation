import { ECRRepositoryPolicy } from "src/resources/ecr";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ecr-repository-policy.example";

describeE2e("ECRRepositoryPolicy", () => {
  testLifecycle(ECRRepositoryPolicy, runPrefix, example);
});
