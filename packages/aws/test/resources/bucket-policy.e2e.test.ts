import { BucketPolicy } from "src/resources/s3/bucket-policy";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./bucket-policy.example";

describeE2e("BucketPolicy", () => {
  testLifecycle(BucketPolicy, runPrefix, example);
});
