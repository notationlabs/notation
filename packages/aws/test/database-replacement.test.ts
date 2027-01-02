import { expect, it } from "vitest";
import { DocDBInstance } from "src/resources/docdb";
import { EC2NatGateway } from "src/resources/ec2";
import { KinesisStreamConsumer } from "src/resources/kinesis";
import { NeptuneDBCluster, NeptuneDBInstance } from "src/resources/neptune";
import {
  RDSDBCluster,
  RDSDBClusterEndpoint,
  RDSDBInstance,
  RDSDBProxy,
} from "src/resources/rds";

it.each([
  ["RDSDBCluster", RDSDBCluster],
  ["RDSDBInstance", RDSDBInstance],
  ["NeptuneDBCluster", NeptuneDBCluster],
  ["NeptuneDBInstance", NeptuneDBInstance],
  ["RDSDBProxy", RDSDBProxy],
  ["RDSDBClusterEndpoint", RDSDBClusterEndpoint],
  ["DocDBInstance", DocDBInstance],
  ["KinesisStreamConsumer", KinesisStreamConsumer],
  ["EC2NatGateway", EC2NatGateway],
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
