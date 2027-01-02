import { CognitoGroupMembership } from "src/resources/cognito-identity-provider";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./cognito-group-membership.example";

describeE2e("CognitoGroupMembership", () => {
  testLifecycle(CognitoGroupMembership, runPrefix, example);
});
