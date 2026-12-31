---
"@notation/aws": minor
"@notation/reconciler": patch
---

Add `dynamodb.Table` to `@notation/aws/resources`, which manages a DynamoDB table with its indexes, stream, encryption, expiry (TTL), point-in-time recovery, deletion protection and tags. Deploy leaves an optional setting alone until config sets it. It refuses to replace a table, because the new table would be empty, unless you override the protection. Deploy doesn't take over a table that it didn't create.
