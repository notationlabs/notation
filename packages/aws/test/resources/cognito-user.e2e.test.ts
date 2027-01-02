import { CognitoUser } from "src/resources/cognito-identity-provider";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-user.example";

describeE2e("CognitoUser", () => {
  testLifecycle(CognitoUser, runPrefix, example);
});
