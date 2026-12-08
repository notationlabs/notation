---
"@notation/cloudflare": minor
---

Add `r2.R2CustomDomain`, which serves an R2 bucket's objects at a host name in one of the account's zones. It takes `Domain`, `ZoneId`, `Enabled`, `MinTLS` and `Ciphers`, and outputs `ZoneName` and `Status`. The deploy waits up to 10 minutes for the domain's certificate to become active. Deploy fails when the domain is already attached to a bucket, and when `MinTLS` is removed from the config, since Cloudflare can't remove it. Cloudflare answers a wildcard domain, and a cipher name that it doesn't support, with the internal error 10001, and fails it on every attempt. Deploy fails at once on that error, and names those causes.
