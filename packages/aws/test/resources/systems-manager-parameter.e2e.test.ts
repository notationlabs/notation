import { SystemsManagerParameter } from "src/resources/ssm";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./systems-manager-parameter.example";

describeE2e("SystemsManagerParameter", () => {
  testLifecycle(SystemsManagerParameter, runPrefix, example);
});
