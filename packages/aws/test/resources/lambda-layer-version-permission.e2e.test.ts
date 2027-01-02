import { LambdaLayerVersionPermission } from "src/resources/lambda";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./lambda-layer-version-permission.example";

describeE2e("LambdaLayerVersionPermission", () => {
  testLifecycle(LambdaLayerVersionPermission, runPrefix, example);
});
