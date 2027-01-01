# Physical Names Reference

Notation Deploy generates stage-scoped cloud names for resources that define `notation.NameRule` entries in their `Kind`. Generated names isolate stages in shared accounts and allow create-first replacements without collisions.

## Name format

Generated names follow `<prefix><app>--<stage>--<base>-<instance><ending>`:

```blood [blood/packages/notation/resource.blood]
@derive(std.Json)
pub struct NameRule {
    pub param: str
    pub prefix: str = ""
    pub max: u64
    pub ending: str = ""
}
```

| Segment | Source |
| :--- | :--- |
| `<prefix>` | Optional `rule.prefix`, such as `/aws/lambda/` |
| `<app>` | Application name from `notation.Manifest` |
| `<stage>` | Stage name from `notation.Manifest` |
| `<base>` | Normalized ID suffix after dropping any type prefix |
| `<instance>` | Eight lowercase hex characters from 4 random bytes |
| `<ending>` | Optional `rule.ending`, such as `.fifo` |

Because `is_name_safe` forbids `--` in `app` and `stage`, the first `--` ends `<app>` and the second `--` ends `<stage>`. During deploy, `generated_name` draws 4 random bytes from `std.sys.Random.bytes(4)` and hex-encodes them into `<instance>`. The generated name is persisted in state and reused on updates; a replacement generates a new `<instance>` even when keeping the same resource ID.

During planning, uncreated resources and replacements expose `{"$unknown":"after-apply"}` for generated names. `notation.physical_field(kind)` identifies the generated-name field on each built-in resource kind so self-references do not create dependency edges.

## Validation rules

Identifiers follow three validation contracts before physical name generation:

| Identifier | Validation rule |
| :--- | :--- |
| Config app and stage | `1` to `32` chars from `a-z`, `0-9`, `-` with no leading, trailing, or double `-` |
| Service and high-level IDs | `1` to `64` ASCII letters, digits, `-`, or `_` |
| Low-level resource IDs | `1` to `64` non-empty bytes |

`notation.Id` is a `Copy` struct storing up to 64 bytes. `notation.checked_id` and `notation.service_id` enforce the alphanumeric-hyphen-underscore rule (`ID_RULE`). `notation.resource_id` accepts any 1-to-64-byte string so provider prefixes such as `index:` remain intact.

When building `<base>`, `name_body` splits `id` on `:`, drops the leading type prefix when multiple parts exist, joins remaining parts with `-`, and passes the result through `name_part`:

```blood [blood/packages/notation/resource.blood]
pub fn name_part(base: str) -> str {
    let words: Vec<str> = []
    let word = ""
    for c in std.text.lower(base).chars() {
        if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') {
            word.push_char(c)
        } else if !word.is_empty() {
            words.push(std.mem.take(mut word))
        }
    }
    if !word.is_empty() {
        words.push(word)
    }
    std.text.join(words, "-")
}
```

For example, `sqs-queue:orders` contributes `orders` to `<base>`. Joining runs of ASCII letters and digits with single `-` ensures `<base>` contains no `--`.

## Length truncation

`name_body` computes `room = rule.max - 9 - rule.ending.len()` to reserve space for the hyphen, 8 hex digits, and `rule.ending`. If `<prefix><app>--<stage>--<base>` exceeds `room`, it is sliced to `room` bytes and trailing `-` characters are trimmed before appending `-${instance}${ending}`.

Built-in provider schemas register these `NameRule` limits:

| Resource | Max length |
| :--- | :--- |
| AWS Lambda function | `64` |
| AWS Lambda IAM role | `64` |
| AWS SQS queue | `80` |
| AWS API Gateway API | `128` |
| AWS EventBridge bus | `256` |
| AWS EventBridge rule | `64` |
| AWS Lambda log group | `512` |
| Cloudflare Worker | `54` |
| Cloudflare Account Token | `120` |
| Cloudflare Secrets Store Secret | `255` |

Each resource targets a specific generated parameter name:

| Resource | Generated parameter |
| :--- | :--- |
| AWS Lambda function | `FunctionName` |
| AWS Lambda IAM role | `RoleName` |
| AWS SQS queue | `QueueName` |
| AWS API Gateway API | `Name` |
| AWS EventBridge bus | `Name` |
| AWS EventBridge rule | `Name` |
| AWS Lambda log group | `logGroupName` |
| Cloudflare Worker | `ScriptName` |
| Cloudflare Account Token | `Name` |
| Cloudflare Secrets Store Secret | `Name` |

AWS Lambda log groups apply the prefix `/aws/lambda/` inside the `512`-character limit. FIFO SQS queues append `.fifo` after the random suffix inside the `80`-character limit. Cloudflare Workers enforce `54` instead of `63` so preview URLs can prepend an 8-character version prefix and hyphen inside a 63-character DNS label.

## Uniqueness checks

Deploy checks identifier and name uniqueness across four points:

| Check | Enforcement |
| :--- | :--- |
| Graph resource IDs | `declared_twice` rejects duplicate resource IDs |
| Durable Object namespaces | `Infra.add_namespace` rejects duplicate namespace IDs |
| Worker bindings and secrets | `missing_outputs` and `contribute_to` reject duplicate names |
| Provider pre-create checks | `create_named` and `find_api` refuse adopting conflicting names |

`declared_twice` suppresses duplicate reports for owned child resources such as `lambda:ship:role` when `lambda:ship` itself is already reported. For Cloudflare resources that assign an account ID on creation, `notation.cloudflare.create_named` checks whether the name already exists before issuing `POST`, refuses conflicts, and retries lookup up to 5 times with a 1000 ms pause after ambiguous network errors.

## Explicit names

Resources without `NameRule` entries take their cloud name directly from parameters. Examples include Cloudflare `R2Bucket`, `KVNamespace`, `Queue`, `ArtifactsNamespace`, `ArtifactsRepository`, `VectorizeIndex`, `DNSRecord`, `Tunnel`, `RulesList`, and `Workflow`. Compose stage-scoped names with `notation.Infra.app()` and `notation.Infra.stage()`:

```blood [infra/storage.blood]
let app = notation.Infra.app()
let stage = notation.Infra.stage()
let bucket = notation.cloudflare.r2_bucket(
    id: "receipts",
    name: "$app--$stage--receipts",
)
```

Read actual cloud names through resource outputs such as `worker.script_name()` rather than recomputing them.

## Container and parent-scoped names

Durable Object container resources generate names separate from `NameRule`:

| Resource | Name format |
| :--- | :--- |
| Container application | `<app>-<stage>-<base>-<sha256_8>` |
| Container image repository | `<app>--<stage>--<repo>` |

`<base>` comes from `name_part(id)`, and `<sha256_8>` is the first 8 hex characters of the SHA-256 hash of `[app, stage, id]` encoded as JSON. When a container application name starts with a digit, `application_name` prepends `c-`. Validation enforces 1 to 253 bytes with no leading digit, no leading or trailing `-`, and no `--`. Default image repositories replace an empty `name_part(id)` with `"namespace"` and must be lowercase names of at most 255 characters.

Parent-scoped resources require uniqueness only inside their parent:

| Resource | Parent scope |
| :--- | :--- |
| AWS API Gateway authorizer | `Name` within `ApiId` |
| AWS API Gateway route | `RouteKey` within `ApiId` |
| AWS EventBridge rule | `Name` alongside `EventBusName` |
| AWS Lambda permission | `StatementId` within `FunctionName` |

API Gateway authorizers default `Name` to the checked authorizer `id`.

## Replacement interaction

The planner assigns each replacement either create-first or delete-first order:

- **Create-first** – Selected when `kind.names` is not empty, or when `kind.create_first` is set and a param forces the replace. Deploy creates the replacement alongside the live resource, updates dependents, and deletes the retired instance afterward. For example, `cloudflare/kv/KVValue` and `KVJsonValue` set `create_first: true` without `NameRule` entries.
- **Delete-first** – Selected for resources with fixed explicit names and `create_first: false`, and for `create_first` types when only `--replace` asks for the replace. Deploy deletes blockers and removes the old instance before creating the replacement.

When a resource is replaced solely because an upstream dependency undergoes a delete-first replacement, the planner overrides `node.replace_order` to `.DeleteFirst` regardless of whether the dependent has a generated name.
