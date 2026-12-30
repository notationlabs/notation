---
"@notation/utils": patch
"@notation/resource": patch
"@notation/reconciler": patch
"@notation/cloudflare": patch
"@notation/aws": patch
---

Fix deploys that dropped a config key called `__proto__` without an error, such as a tag with that name. The provider now receives the key, and plan shows a change to it.

A contribution to a map can now also set a key such as `constructor`, which failed before with a conflict. A tag or a map entry with such a name is now removed from a Lambda function, a log group or an API Gateway resource when config no longer sets it.
