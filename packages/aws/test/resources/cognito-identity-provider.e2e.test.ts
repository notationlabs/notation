import { CognitoIdentityProvider } from "src/resources/cognito-identity-provider";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-identity-provider.example";

describeE2e("CognitoIdentityProvider", () => {
  testLifecycle(CognitoIdentityProvider, runPrefix, example);
});
