/** @module-tag cost */
import { KinesisStreamConsumer } from "src/resources/kinesis";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./kinesis-stream-consumer.example";

describeE2e("KinesisStreamConsumer", () => {
  testLifecycle(KinesisStreamConsumer, runPrefix, example);
});
