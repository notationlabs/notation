---
"@notation/cloudflare": patch
---

Refuse more inputs of `Workflow`, `$workflow` and `WorkflowsScriptTriggers` that Cloudflare refuses, before a request sends them:

- A number outside 1 to 7 for a day of the week in a cron expression, such as `0`. Cloudflare counts from 1 for Sunday to 7 for Saturday.
- A line break in a cron expression.
- More than 5 triggers with the same repository event of Artifacts and different filters.
- A number or a boolean for `namespace` or `repo_name` in the filter of `cf.artifacts.repo.created`.
