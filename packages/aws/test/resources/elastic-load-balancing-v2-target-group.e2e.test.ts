import { ElasticLoadBalancingV2TargetGroup } from "src/resources/elastic-load-balancing-v2/elastic-load-balancing-v2-target-group";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./elastic-load-balancing-v2-target-group.example";

describeE2e("ElasticLoadBalancingV2TargetGroup", () => {
  testLifecycle(ElasticLoadBalancingV2TargetGroup, runPrefix, example);
});
