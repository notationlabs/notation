---
"@notation/cloudflare": minor
---

Add `gateway.GatewayTrafficProfile`, `gateway.GatewayProxyEndpoint` and `gateway.GatewayPacFile` to `@notation/cloudflare/resources`. They manage reusable expressions for Gateway policies, proxies for browsers, and the files that tell browsers which proxy to use. They are untested, so deploy changes them in place but refuses to replace them. A Blood app can declare them too. The API token needs the Zero Trust Write permission.
