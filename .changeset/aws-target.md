---
"@notation/cloudflare": minor
"@notation/core": minor
"@notation/cli": minor
"@notation/reconciler": minor
"@notation/aws": minor
"@notation/utils": minor
---

Notation saves the AWS account and region of a stage. `plan`, `deploy` and `destroy` stop before they read or change a resource if `AWS_REGION` or the AWS credentials point to another place. Before, a deploy in another region created a second copy of the resources, and a destroy forgot the original ones.

A stage from an earlier release gets its account and region from the ARNs in its state. If a record has no ARN and the other records don't help, pass `--confirm-target <account>/<region>` after you have checked where the resource is. If an earlier release already deployed a stage in several regions, run `destroy` in each listed account and region, starting with any retired instances.

An earlier CLI ignores the saved account and region, so update it on every machine and update `@notation/aws` in each TypeScript project. The Blood CLI needs a new state store for a stage with AWS resources: update `@notation/cloudflare`, let the active deploys of every stage finish, and run `notation state deploy`.

With the Blood CLI, the TypeScript classes that call the clients of `@notation/aws` stay in the AWS account that the login check found. A profile that switches accounts during `plan`, `deploy` or `destroy` now stops the command. Before, a class of the app could create, change or delete a resource in the other account.
