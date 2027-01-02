import { CognitoManagedLoginBranding } from "src/resources/cognito-identity-provider";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-managed-login-branding.example";

describeE2e("CognitoManagedLoginBranding", () => {
  testLifecycle(CognitoManagedLoginBranding, runPrefix, example);
});
