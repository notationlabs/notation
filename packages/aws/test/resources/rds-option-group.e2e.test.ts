import { RDSOptionGroup } from "src/resources/rds/rds-option-group";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./rds-option-group.example";

describeE2e("RDSOptionGroup", () => {
  testLifecycle(RDSOptionGroup, runPrefix, example);
});
