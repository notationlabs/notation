import { CognitoUserPoolDomain } from "src/resources/cognito-identity-provider";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-user-pool-domain.example";

describeE2e("CognitoUserPoolDomain", () => {
  testLifecycle(CognitoUserPoolDomain, runPrefix, example);
});
