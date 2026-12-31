import { AiGatewayCustomProviderCost } from "src/resources/ai-gateway/ai-gateway-custom-provider-cost";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ai-gateway-custom-provider-cost.example";

describeE2e("AiGatewayCustomProviderCost", () => {
  testLifecycle(AiGatewayCustomProviderCost, runPrefix, example);
});
