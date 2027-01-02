/** @module-tag cost */
import { KinesisStream } from "src/resources/kinesis";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./kinesis-stream.example";

describeE2e("KinesisStream", () => {
  testLifecycle(KinesisStream, runPrefix, example);
});
