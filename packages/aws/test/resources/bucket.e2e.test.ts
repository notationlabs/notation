import { Bucket } from "src/resources/s3/bucket";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./bucket.example";

describeE2e("Bucket", () => {
  testLifecycle(Bucket, runPrefix, example);
});
