import { CognitoUserPool } from "src/resources/cognito-identity-provider";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-user-pool.example";

describeE2e("CognitoUserPool", () => {
  testLifecycle(CognitoUserPool, runPrefix, example);
});
