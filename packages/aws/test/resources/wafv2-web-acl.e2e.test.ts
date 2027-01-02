/** @module-tag cost */
import { WAFV2WebACL } from "src/resources/wafv2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./wafv2-web-acl.example";

describeE2e("WAFV2WebACL", () => {
  testLifecycle(WAFV2WebACL, runPrefix, example);
});
