import { CognitoIdentityPool } from "src/resources/cognito-identity";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-identity-pool.example";

describeE2e("CognitoIdentityPool", () => {
  testLifecycle(CognitoIdentityPool, runPrefix, example);
});
