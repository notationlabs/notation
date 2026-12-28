---
"@notation/resource": minor
"@notation/reconciler": minor
"@notation/core": minor
"@notation/cli": minor
"@notation/aws": minor
"@notation/cloudflare": minor
"@notation/std": minor
---

Every resource ID now starts with its provider and product. `sqs-queue:orders` is `aws:sqs-queue:orders`, and a KV namespace with the ID `orders` is `cloudflare:kv-namespace:orders`. Resources of different providers or types can now have the same name in your code.

The first deploy or destroy renames the IDs in the state. It doesn't change or replace any resource. After that, an earlier version of the CLI refuses to work with the app. Its error message says to destroy the stack. Don't do that. Upgrade the CLI instead.

Use the new IDs in `--replace`, `--credential` and `--override-loss-protection`, and in scripts that read JSON output.
