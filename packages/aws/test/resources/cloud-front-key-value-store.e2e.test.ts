import { CloudFrontKeyValueStore } from "src/resources/cloudfront/cloud-front-key-value-store";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cloud-front-key-value-store.example";

describeE2e("CloudFrontKeyValueStore", () => {
  testLifecycle(CloudFrontKeyValueStore, runPrefix, example);
});
