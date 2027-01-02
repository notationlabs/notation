import { BucketLogging } from "src/resources/s3/bucket-logging";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./bucket-logging.example";

describeE2e("BucketLogging", () => {
  testLifecycle(BucketLogging, runPrefix, example);
});
