/** @module-tag cost */
import { KafkaCluster } from "src/resources/kafka";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./kafka-cluster.example";

describeE2e("KafkaCluster", () => {
  testLifecycle(KafkaCluster, runPrefix, example);
});
