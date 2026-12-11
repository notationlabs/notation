---
"@notation/cloudflare": patch
---

A deploy that creates an R2 bucket, or creates it again, and then a resource that depends on it no longer fails while Cloudflare still answers that the new bucket doesn't exist, which it can do for a few seconds after the create. The create of an `R2LifecycleRule`, `R2PublicAccess` or `R2CustomDomain`, and the update of an `R2LifecycleRule` or `R2CustomDomain`, now try again every 2 seconds while it does, until deploy's attempts run out, which takes about a minute with the default of 30 attempts. After that they fail as before.
