# Generated names

Notation records the name it chose for a cloud resource. Both engines reuse it on an update. A replacement can receive a different name even when it keeps the same resource ID.

## Format

```text [Name]
<prefix><app>--<stage>--<base>-<eight hex digits><ending>
```

For the default base, remove the first colon-delimited component when the ID has a prefix. Lowercase the remaining text and join runs of ASCII letters and digits with single hyphens. An ID of `sqs-queue:orders` contributes `orders`.

The formatter reserves space for the ending, the final hyphen and the eight hex digits. It shortens the body to the available length and removes trailing hyphens. An SQS FIFO name ends in `.fifo` after the random part.

## Built-in rules

| Resource | Parameter | Maximum length |
| --- | --- | ---: |
| HTTP API | `Name` | 128 |
| Lambda | `FunctionName` | 64 |
| IAM role | `RoleName` | 64 |
| Lambda log group | `logGroupName` with prefix `/aws/lambda/` | 512 |
| SQS queue | `QueueName` | 80 |
| EventBridge bus | `Name` | 256 |
| EventBridge rule | `Name` | 64 |
| Worker | `ScriptName` | 54 |
| Cloudflare account token | `Name` | 120 |
| Secrets Store secret | `Name` | 255 |

The limits include prefixes and endings. These rules apply to fields marked for generated names. Other declarations take an explicit provider name, for example a [Cloudflare queue](../providers/cloudflare/queues.md), an [R2 bucket](../providers/cloudflare/r2.md) or an [Artifacts repository](../providers/cloudflare/artifacts.md). Follow that provider's uniqueness and replacement rules.

## Keep a name across a migration

Use the same deployment and ID. [Check the plan](../core/moving-from-typescript.md) before applying changes. Read the actual name through an output such as `worker.script_name()`. A freshly calculated name could refer to a replacement or to no resource at all.
