---
"@notation/cloudflare": minor
---

Add `aiGateway` to `@notation/cloudflare/resources`, for Cloudflare AI Gateway. `AiGateway` manages a gateway, `AiGatewayPolicy` its policies, `AiGatewayModelAlias` its model aliases, `AiGatewayCustomDomain` its hostnames and `AiGatewayDataset` its datasets. `AiGatewayCustomProvider` and `AiGatewayCustomProviderCost` manage a custom provider of the account and the prices of its models. Deploy refuses to take over an existing gateway, and refuses an update that could delete a gateway's logs. The API token needs the AI Gateway Write permission.
