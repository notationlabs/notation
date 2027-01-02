import { it } from "vitest";
import { ElasticLoadBalancingV2TargetGroup } from "src/resources/elastic-load-balancing-v2";
import { describeE2e, runPrefix } from "../e2e";
import { expectConflict } from "./conflict";
import { example } from "./elastic-load-balancing-v2-target-group.example";

describeE2e(
  "ElasticLoadBalancingV2TargetGroup with a name that is taken",
  () => {
    // AWS answers a create with the same settings with the existing target
    // group, so only Notation's own check refuses this one.
    it("refuses to create it with the same settings", async () => {
      const { config } = example(runPrefix);
      await expectConflict({
        prefix: runPrefix,
        first: () => new ElasticLoadBalancingV2TargetGroup("first", { config }),
        second: () =>
          new ElasticLoadBalancingV2TargetGroup("second", { config }),
      });
    });
  },
);
