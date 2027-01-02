import { expect, it } from "vitest";
import { NeptuneDBCluster, NeptuneDBInstance } from "src/resources/neptune";
import { RDSDBCluster, RDSDBInstance } from "src/resources/rds";

it.each([
  ["RDSDBCluster", RDSDBCluster],
  ["RDSDBInstance", RDSDBInstance],
  ["NeptuneDBCluster", NeptuneDBCluster],
  ["NeptuneDBInstance", NeptuneDBInstance],
])("%s refuses a replacement that the user asks for", (_name, type) => {
  const config = { Engine: "neptune" };
  const reject = (requested: boolean) =>
    (type.rejectChange as any)(config, config, {
      replace: requested,
      requested,
    });
  expect(reject(true)).toMatch(/^Replacing this .* would/);
  expect(reject(false)).toBeUndefined();
});
