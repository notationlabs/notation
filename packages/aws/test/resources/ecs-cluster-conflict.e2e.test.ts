import { it } from "vitest";
import { ECSCluster } from "src/resources/ecs";
import { describeE2e, runPrefix } from "../e2e";
import { expectConflict } from "./conflict";
import { example } from "./ecs-cluster.example";

describeE2e("ECSCluster with a name that is taken", () => {
  // AWS answers a create with the same arguments with the existing cluster, so
  // only Notation's own check refuses this one.
  const conflict = () =>
    expectConflict({
      prefix: runPrefix,
      first: () => new ECSCluster("first", example(runPrefix)),
      second: (params) =>
        new ECSCluster("second", {
          config: params as ReturnType<typeof example>["config"],
        }),
    });

  it("refuses to create it with the same params", conflict);

  // A deleted cluster stays INACTIVE for a while. It must not count as existing.
  it("does the same again after the first cluster is deleted", conflict);
});
