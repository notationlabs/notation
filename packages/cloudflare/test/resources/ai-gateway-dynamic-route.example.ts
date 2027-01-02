import { AiGateway } from "src/resources/ai-gateway";
import { gatewayConfig } from "./ai-gateway.example";

export const example = (prefix: string) => {
  const gateway = new AiGateway("gateway", { config: gatewayConfig(prefix) });
  const config = {
    GatewayId: gateway.outputRef("GatewayId"),
    RouteName: `${prefix}-support`,
    Elements: [
      {
        id: "start",
        type: "start" as const,
        outputs: { next: { elementId: "model" } },
      },
      {
        id: "model",
        type: "model" as const,
        properties: {
          provider: "openai",
          model: "gpt-4o-mini",
          timeout: 60000,
          retries: 1,
        },
        // Cloudflare refuses a model without a fallback.
        outputs: {
          success: { elementId: "end" },
          fallback: { elementId: "end" },
        },
      },
      { id: "end", type: "end" as const, outputs: {} },
    ],
  };
  return {
    dependencies: { gateway },
    config,
    drift: { ...config, RouteName: `${prefix}-drift` },
    changed: { ...config, RouteName: `${prefix}-sales` },
  };
};
