import { RDSDBParameterGroup } from "src/resources/rds/rdsdb-parameter-group";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./rdsdb-parameter-group.example";

describeE2e("RDSDBParameterGroup", () => {
  testLifecycle(RDSDBParameterGroup, runPrefix, example);
});
