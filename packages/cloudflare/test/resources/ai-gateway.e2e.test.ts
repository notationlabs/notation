import { AiGateway } from "src/resources/ai-gateway/ai-gateway";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ai-gateway.example";

describeE2e("AiGateway", () => {
  testLifecycle(AiGateway, runPrefix, example);
});
