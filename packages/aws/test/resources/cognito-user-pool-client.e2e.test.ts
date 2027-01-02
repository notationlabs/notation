import { CognitoUserPoolClient } from "src/resources/cognito-identity-provider";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-user-pool-client.example";

describeE2e("CognitoUserPoolClient", () => {
  testLifecycle(CognitoUserPoolClient, runPrefix, example);
});
