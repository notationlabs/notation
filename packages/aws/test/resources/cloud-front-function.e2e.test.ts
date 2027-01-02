import { CloudFrontFunction } from "src/resources/cloudfront";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cloud-front-function.example";

describeE2e("CloudFrontFunction", () => {
  testLifecycle(CloudFrontFunction, runPrefix, example);
});
