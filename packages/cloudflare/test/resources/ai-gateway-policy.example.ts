import { AiGateway } from "src/resources/ai-gateway";
import { gatewayConfig } from "./ai-gateway.example";

export const example = (prefix: string) => {
  const gateway = new AiGateway("gateway", { config: gatewayConfig(prefix) });
  const config = {
    GatewayId: gateway.outputRef("GatewayId"),
    PolicyName: `${prefix}-cap`,
    Actor: "{cf.user.email}",
    Condition: "true",
    Resource: {},
    Action: {
      type: "limit" as const,
      amount: 10,
      technique: "named-interval" as const,
      period: "daily" as const,
    },
  };
  return {
    dependencies: { gateway },
    config: { ...config, Enabled: false },
    drift: { ...config, PolicyName: `${prefix}-drift` },
    // Leaves out Enabled, so that the update sets it back to true.
    changed: { ...config, Action: { ...config.Action, amount: 20 } },
  };
};
