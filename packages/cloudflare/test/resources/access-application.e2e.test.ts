import { describe } from "vitest";
import { AccessApplication } from "src/resources/access";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./access-application.example";

// A zone in the test account. The test protects a name under it that has no DNS
// record, and never its apex.
const describeWithZone = process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME
  ? describeE2e
  : describe.skip;

describeWithZone("AccessApplication", () => {
  testLifecycle(AccessApplication, runPrefix, example);
});
