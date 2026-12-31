import { AiGateway } from "src/resources/ai-gateway";
import { gatewayConfig } from "./ai-gateway.example";

export const example = (prefix: string) => {
  const gateway = new AiGateway("gateway", { config: gatewayConfig(prefix) });
  const config = {
    GatewayId: gateway.outputRef("GatewayId"),
    Hostname: `${prefix}-ai.${process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME}`,
    ZoneId: process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID!,
  };
  return {
    dependencies: { gateway },
    config,
    changed: { ...config, MinTLS: "1.2" as const },
  };
};
