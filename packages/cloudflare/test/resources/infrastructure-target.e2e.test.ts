import { InfrastructureTarget } from "src/resources/infrastructure-targets/infrastructure-target";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./infrastructure-target.example";

describeE2e("InfrastructureTarget", () => {
  testLifecycle(InfrastructureTarget, runPrefix, example);
});
