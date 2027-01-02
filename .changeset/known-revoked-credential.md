---
"@notation/core": patch
---

**Known problem, also in v0.45.0:** in rare cases, a resource can lose access after a failed deploy. This can happen if the deploy renews a credential, such as a Cloudflare API token, and then can't delete a resource that uses it. The resource then still has the old credential, which no longer works. Fix what stopped the delete, and run `notation deploy` again until it succeeds.
