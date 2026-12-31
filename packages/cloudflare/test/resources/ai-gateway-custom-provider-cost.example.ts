import { AiGatewayCustomProvider } from "src/resources/ai-gateway";

export const example = (prefix: string) => {
  const provider = new AiGatewayCustomProvider("provider", {
    config: {
      ProviderName: `${prefix}-models`,
      Slug: prefix,
      BaseUrl: "https://models.example.com",
      Enable: false,
      Headers: "{}",
    },
  });
  const config = {
    CustomProviderId: provider.outputRef("CustomProviderId"),
    Model: "small-1",
    TokenPricing: { input_tokens: 0.000001, output_tokens: 0.000002 },
    Enable: true,
  };
  return {
    dependencies: { provider },
    config: { ...config, ModelRule: "starts-with" as const },
    drift: { ...config, Model: "small-2" },
    // Leaves out ModelRule, so that the update sets it back to equals.
    changed: {
      ...config,
      TokenPricing: { input_tokens: 0.000001, output_tokens: 0.000003 },
    },
    writeOnly: ["TokenPricing" as const],
  };
};
