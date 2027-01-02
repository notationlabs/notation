import { it } from "vitest";
import { RDSDBSubnetGroup } from "src/resources/rds";
import { describeE2e, runPrefix } from "../e2e";
import { expectConflict } from "./conflict";
import { example } from "./rdsdb-subnet-group.example";

describeE2e("RDSDBSubnetGroup with a name that is taken", () => {
  it("refuses to create it and leaves the other one unchanged", async () => {
    const { config, changed } = example(runPrefix);
    await expectConflict({
      prefix: runPrefix,
      first: () => new RDSDBSubnetGroup("first", { config }),
      second: () => new RDSDBSubnetGroup("second", { config: changed }),
    });
  });
});
