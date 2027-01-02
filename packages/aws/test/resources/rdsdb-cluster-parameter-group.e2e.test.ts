import { RDSDBClusterParameterGroup } from "src/resources/rds/rdsdb-cluster-parameter-group";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./rdsdb-cluster-parameter-group.example";

describeE2e("RDSDBClusterParameterGroup", () => {
  testLifecycle(RDSDBClusterParameterGroup, runPrefix, example);
});
