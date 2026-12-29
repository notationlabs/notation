---
"@notation/cli": minor
"@notation/reconciler": minor
"@notation/resource": minor
"@notation/state": minor
"@notation/aws": minor
"@notation/cloudflare": minor
---

For a short time after an update, `plan` and `deploy` ignore a field that the provider still returns with its old value. They used to report it as drift. SQS, for example, can return the old value for up to a minute.
