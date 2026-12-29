---
"@notation/cli": minor
"@notation/core": minor
"@notation/reconciler": minor
"@notation/resource": minor
"@notation/aws": minor
"@notation/cloudflare": minor
"@notation/std": minor
"@notation/build": minor
"@notation/infisical": minor
"@notation/1password": minor
---

**A deploy that deletes data now needs your approval.** This can stop a CI job that worked before. `deploy` lists what would be lost, such as the messages in a queue, and asks. If it can't ask, it changes nothing, exits with code 3 and prints a command with `--approve <code>`. The code approves only that list, for that app and stage. `notation destroy` works in the same way, and asks before it deletes anything.

Pass `--yes` to go on without a question, for example in a job that removes preview stages. `watch` never deletes data.

`deployApp` and `destroyApp` have an `approval` option. Without it, they refuse to delete data. Pass the `approval` from `reviewApp`, or `"all"`.

Each resource class has to set `deletes` to the name of the data that a delete loses, such as `"messages"`, or to `false`:

```ts
const queue = resource<QueueSchema>({
  type: "aws/sqs/Queue",
  provider: "@notation/aws/resources",
  deletes: "messages",
});
```
