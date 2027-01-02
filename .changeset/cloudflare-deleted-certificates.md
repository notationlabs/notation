---
"@notation/cloudflare": patch
---

Deploy creates a Cloudflare certificate again if someone deleted it outside deploy and Cloudflare still returns it with the status `deleted`. This applies to `SSLCertificatePack`, `SSLKeylessCertificate`, `SSLOriginPullCertificate`, `SSLHostnameOriginPullCertificate` and `SSLOriginTrustStoreCertificate`. A revoked `SSLClientCertificate` counts as deleted too.
