import { AiGateway } from "src/resources/ai-gateway";
import { gatewayConfig } from "./ai-gateway.example";

export const example = (prefix: string) => {
  const gateway = new AiGateway("gateway", { config: gatewayConfig(prefix) });
  const config = {
    GatewayId: gateway.outputRef("GatewayId"),
    AliasName: `${prefix}-chat`,
    Models: [{ model: "openai/gpt-4o-mini" }],
  };
  return {
    dependencies: { gateway },
    config: { ...config, Routing: { algorithm: "preferred" as const } },
    drift: { ...config, AliasName: `${prefix}-drift` },
    // Leaves out Routing, so that the update clears it.
    changed: {
      ...config,
      Models: [{ model: "openai/gpt-4o-mini" }, { model: "openai/gpt-4o" }],
    },
  };
};
