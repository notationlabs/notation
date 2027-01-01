import { describe } from "vitest";
import { WorkersCustomDomain } from "src/resources/workers-routing";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./workers-custom-domain.example";

// A zone in the test account. The test attaches a name under it, and never its
// apex.
const describeWithZone = process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME
  ? describeE2e
  : describe.skip;

describeWithZone("WorkersCustomDomain", () => {
  testLifecycle(WorkersCustomDomain, runPrefix, example);
});
