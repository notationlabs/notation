---
"@notation/cloudflare": minor
---

Add `emailSecurity` and `emailRouting` to `@notation/cloudflare/resources`. `emailSecurity` manages the domains that Cloudflare Email Security protects, with allow policies, blocked senders, content policies, trusted domains, TLS restrictions and URL ignore patterns. Deploy asks for approval before it deletes a protected domain. `emailRouting.EmailRoutingRule` forwards, drops or hands a Worker the mail for an address. These resources are **untested**, so deploy refuses to replace them. A Blood app can declare the allow policies, blocked senders, trusted domains, TLS restrictions and URL ignore patterns. The API token needs the Cloud Email Security: Write permission for Email Security, and Email Routing Rules Write for routing rules.
