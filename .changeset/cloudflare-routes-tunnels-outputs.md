---
"@notation/cloudflare": minor
---

Add these Cloudflare resources:

- `AiGatewayDynamicRoute` chooses a model for each request to an AI Gateway.
- `AiGatewayProviderKey` lets an AI Gateway use a provider's key from the Secrets Store.
- `MagicTransitGreTunnel`, `MagicTransitRoute`, `MagicTransitSiteWan` and `MagicTransitSiteLan` connect your network to Cloudflare.
- `StreamLiveOutput` forwards a live broadcast to another platform.
- `CloudforceOneMonitoredDomain` watches a domain for leaked credentials.

All except `AiGatewayDynamicRoute` are **Untested**. They only follow Cloudflare's documentation, and deploy refuses to replace them.

`AiGatewayDynamicRoute` and `AiGatewayProviderKey` have a Blood version.
