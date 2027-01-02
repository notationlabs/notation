import { BucketRequestPayment } from "src/resources/s3/bucket-request-payment";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./bucket-request-payment.example";

describeE2e("BucketRequestPayment", () => {
  testLifecycle(BucketRequestPayment, runPrefix, example);
});
