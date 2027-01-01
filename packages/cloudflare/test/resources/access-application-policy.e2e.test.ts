import { AccessApplicationPolicy } from "src/resources/access";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./access-application-policy.example";

describeE2e("AccessApplicationPolicy", () => {
  testLifecycle(AccessApplicationPolicy, runPrefix, example);
});
