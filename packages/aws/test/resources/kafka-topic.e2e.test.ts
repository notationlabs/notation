/** @module-tag cost */
import { KafkaTopic } from "src/resources/kafka";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./kafka-topic.example";

describeE2e("KafkaTopic", () => {
  testLifecycle(KafkaTopic, runPrefix, example);
});
