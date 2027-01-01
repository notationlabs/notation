---
"@notation/cloudflare": minor
---

Add `access.AccessApplication` and `access.AccessApplicationPolicy` to `@notation/cloudflare/resources`. An application puts a Cloudflare Access login in front of hostnames, private addresses, Workers, infrastructure targets or a SAML service, and uses the reusable policies in `Policies`. An `AccessApplicationPolicy` belongs to one application, as an infrastructure application needs. Deploy changes both in place. It never takes over an existing application, and refuses to replace one, because everyone could reach the origin in between. The API token needs the Access: Apps and Policies Write permission.
