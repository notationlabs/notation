import { CognitoResourceServer } from "src/resources/cognito-identity-provider";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-resource-server.example";

describeE2e("CognitoResourceServer", () => {
  testLifecycle(CognitoResourceServer, runPrefix, example);
});
