import { CognitoGroup } from "src/resources/cognito-identity-provider";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-group.example";

describeE2e("CognitoGroup", () => {
  testLifecycle(CognitoGroup, runPrefix, example);
});
