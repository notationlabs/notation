import { CodeBuildProject } from "src/resources/codebuild";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./code-build-project.example";

describeE2e("CodeBuildProject", () => {
  testLifecycle(CodeBuildProject, runPrefix, example);
});
