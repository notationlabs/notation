/** @module-tag cost */
import { KafkaClusterPolicy } from "src/resources/kafka";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./kafka-cluster-policy.example";

describeE2e("KafkaClusterPolicy", () => {
  testLifecycle(KafkaClusterPolicy, runPrefix, example);
});
