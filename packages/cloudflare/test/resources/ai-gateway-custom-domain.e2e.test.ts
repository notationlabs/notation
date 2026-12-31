import { describe } from "vitest";
import { AiGatewayCustomDomain } from "src/resources/ai-gateway/ai-gateway-custom-domain";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ai-gateway-custom-domain.example";

// A zone in the test account. The test attaches a name under it, and never its
// apex.
const describeWithZone =
  process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME &&
  process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID
    ? describeE2e
    : describe.skip;

describeWithZone("AiGatewayCustomDomain", () => {
  testLifecycle(AiGatewayCustomDomain, runPrefix, example);
});
