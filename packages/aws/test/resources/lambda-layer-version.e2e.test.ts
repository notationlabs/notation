import { LambdaLayerVersion } from "src/resources/lambda";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./lambda-layer-version.example";

describeE2e("LambdaLayerVersion", () => {
  testLifecycle(LambdaLayerVersion, runPrefix, example);
});
