/** @module-tag cost */
import { WAFV2WebACLAssociation } from "src/resources/wafv2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./wafv2-web-acl-association.example";

describeE2e("WAFV2WebACLAssociation", () => {
  testLifecycle(WAFV2WebACLAssociation, runPrefix, example);
});
