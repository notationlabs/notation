# CLI

Run the CLI in the folder that has `package.blood`.

| Command | What it does |
|---|---|
| `notation plan` | Shows what deploy will change |
| `notation deploy` | Creates, updates and deletes resources to match the code |
| `notation destroy` | Deletes every resource in the stage |

`--stage prod` uses another stage. `notation plan --json` prints the plan as JSON.

## Plan

`plan` compares the code with what is deployed. Say that the shop is deployed, and you make its queue FIFO:

```blood
let orders = Orders.queue_with(fifo: .Some(true), visibility_timeout: .Some(60))
```

```text
$ notation plan
Planning shop:dev

+/- replace aws/sqs/Queue sqs-queue:orders-failed (create, then delete)
    FifoQueue forces replacement
+/- replace aws/sqs/Queue sqs-queue:orders (create, then delete)
    FifoQueue forces replacement
~ update aws/lambda/LambdaRolePolicy lambda:ship:role-policy
~ update aws/lambda/LambdaRolePolicy lambda:checkout:role-policy
~ update aws/lambda/LambdaFunction lambda:checkout
-/+ replace aws/lambda/LambdaEventSourceMapping sqs-mapping:orders:ship (delete, then create)
    EventSourceArn unknown, may force replacement

Plan: 0 to create, 3 to update, 3 to replace, 0 to recreate, 0 to delete, 27 unchanged.
```

SQS can't turn an existing queue into a FIFO queue, so it is replaced. Its dead-letter queue must be FIFO too, so [`consume`](/docs/blocks) passes the option on, and that queue is also replaced. The other resources refer to the ARN or the URL of `orders`, and the new queue has new ones.

| Symbol | Meaning |
|---|---|
| `+` | Creates the resource |
| `~` | Updates it |
| `+/-` | Creates its replacement, then deletes it |
| `-/+` | Deletes it, then creates its replacement |
| `-` | Deletes it, because it is no longer in the code |

[The playground](/) draws the same plan.

## Deploy

`deploy` and `destroy` make no cloud calls unless you add `--live`. Without it, every operation succeeds, and the result is saved in `.notation/fake`. The playground's Deploy button does this.

This deploys an app to AWS and Cloudflare:

```sh
export AWS_REGION=eu-west-2 AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...
export CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=...
notation deploy --live
```

What was deployed is saved in `.notation/workflows.db`, or in the file that `NOTATION_DATABASE_PATH` names. Keep this file, because `notation` finds your resources with it. The TypeScript CLI uses the same file, so you can [switch between the two](/docs/typescript).

Workers can't be built yet, so `--live` refuses an app that has one, such as the shop.

`deploy` first builds each Lambda function into a Linux program. This needs [Zig](https://ziglang.org), which links the program, and a line in `workspace.blood` for the programs that `notation` writes:

```blood
Workspace {
    members: ["packages/*", "examples/*", "examples/shop/.notation/*"]
}
```

If a deploy stops, run it again. It looks for the resource that it was making, and continues from there.

`deploy` also reads the resources that didn't change in the code. If somebody changed or deleted one of them in the AWS console, `deploy` puts it back.
