---
"@notation/cloudflare": minor
---

Declare the public hostnames of a Cloudflare tunnel with `TunnelConfiguration`, and a Gateway policy with `GatewayRule`. `GatewayRule` is **Untested**, so deploy refuses to replace it. Neither has a Blood version.

`AccessIdentityProvider` now takes the client secret of a provider such as Google, GitHub or Okta as a credential in `ClientSecret`. The Blood version has the option `client_secret`.
