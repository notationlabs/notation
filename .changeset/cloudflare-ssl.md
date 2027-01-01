---
"@notation/cloudflare": minor
---

Add `ssl` to `@notation/cloudflare/resources`. Its nine classes manage certificate packs, keyless certificates, certificate signing requests, client certificates, Origin CA certificates, origin pull certificates and the origin trust store of Cloudflare. They are untested, so plan and deploy refuse to replace them. A Blood app can declare five of them. The API token needs the SSL and Certificates Write permission.
