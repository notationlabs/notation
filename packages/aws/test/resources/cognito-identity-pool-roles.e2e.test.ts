import { CognitoIdentityPoolRoles } from "src/resources/cognito-identity";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-identity-pool-roles.example";

describeE2e("CognitoIdentityPoolRoles", () => {
  testLifecycle(CognitoIdentityPoolRoles, runPrefix, example);
});
