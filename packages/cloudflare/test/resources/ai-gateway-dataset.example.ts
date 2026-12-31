import { AiGateway } from "src/resources/ai-gateway";
import { gatewayConfig } from "./ai-gateway.example";

export const example = (prefix: string) => {
  const gateway = new AiGateway("gateway", { config: gatewayConfig(prefix) });
  const config = {
    GatewayId: gateway.outputRef("GatewayId"),
    DatasetName: `${prefix}-slow`,
    Enable: true,
    Filters: [
      { key: "duration" as const, operator: "gt" as const, value: [1000] },
    ],
  };
  return {
    dependencies: { gateway },
    config,
    drift: { ...config, DatasetName: `${prefix}-drift` },
    changed: { ...config, Enable: false },
  };
};
