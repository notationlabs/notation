import { ECRRepository } from "src/resources/ecr";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ecr-repository.example";

describeE2e("ECRRepository", () => {
  testLifecycle(ECRRepository, runPrefix, example);
});
