import { ACMCertificate } from "src/resources/acm";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./acm-certificate.example";

describeE2e("ACMCertificate", () => {
  testLifecycle(ACMCertificate, runPrefix, example);
});
