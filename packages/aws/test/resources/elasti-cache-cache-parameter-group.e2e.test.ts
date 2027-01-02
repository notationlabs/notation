import { it } from "vitest";
import { ElastiCacheCacheParameterGroup } from "src/resources/elasticache";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { expectConflict } from "./conflict";
import { example } from "./elasti-cache-cache-parameter-group.example";

describeE2e("ElastiCacheCacheParameterGroup", () => {
  testLifecycle(ElastiCacheCacheParameterGroup, runPrefix, example);

  it("refuses to take over a group with the same name", async () => {
    const prefix = `${runPrefix}-taken`;
    await expectConflict({
      prefix,
      first: () => new ElastiCacheCacheParameterGroup("first", example(prefix)),
      second: ({ CacheParameterGroupName }) =>
        new ElastiCacheCacheParameterGroup("second", {
          config: {
            CacheParameterGroupName,
            CacheParameterGroupFamily: "valkey7",
            Description: "Other",
            Parameters: { timeout: "1" },
          },
        }),
    });
  });
});
