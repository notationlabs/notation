# Physical names

Notation Deploy generates stage-scoped physical names from each resource's `notation.NameRule` entries. Choosing a name once and persisting it before the cloud create call isolates stages, allows create-first replacement without collisions, and lets recovery find resources created before a timeout.

## Name generation lifecycle

```mermaid [Physical name assignment and persistence]
sequenceDiagram
  participant ENG as apply()
  participant NAME as assign_names()
  participant STATE as State store
  participant CLOUD as Cloud provider
  ENG->>NAME: raw params + prior record.params
  alt existing instance
    NAME-->>ENG: reuse prior[rule.param]
  else create or replace
    NAME->>NAME: make_name() with 4 random bytes (8 hex)
    NAME-->>ENG: new name + fill_names()
  end
  ENG->>STATE: write Creating record with chosen name
  ENG->>CLOUD: create(instance)
  CLOUD-->>ENG: key and outputs
```

## Rule structure and length budget

Providers attach `NameRule` entries in `Kind.names` (`blood/packages/notation/resource.blood`):

```blood [blood/packages/notation/resource.blood]
@derive(std.Json)
pub struct NameRule {
    pub param: str
    pub prefix: str = ""
    pub max: u64
    pub ending: str = ""
}
```

`name_body()` computes the bounded prefix before the random suffix:

```blood [blood/packages/notation/resource.blood]
pub fn name_body(rule: NameRule, app: str, stage: str, id: str) -> str {
    let parts = id.split(":")
    let base = if parts.len() > 1 { std.text.join(parts.slice(1, parts.len()), "-") } else { id.clone() }
    let body = "${rule.prefix}$app--$stage--${name_part(base)}"
    let room = rule.max - 9 - rule.ending.len()
    if body.len() > room {
        body = body[0..room].clone()
    }
    while body.ends_with("-") {
        body = body[0..body.len() - 1].clone()
    }
    body
}
```

`name_part()` lowercases the ID suffix after dropping the leading `type:` prefix and joins runs of ASCII letters and digits with single hyphens. Subtracting `9` reserves one hyphen plus eight lowercase hex characters, and subtracting `rule.ending.len()` reserves suffixes such as `.fifo`. Trailing hyphens are trimmed before appending `-${hex}${ending}`.

`is_name_safe()` in `blood/packages/cli/main.blood` requires both `app` and `stage` to contain `1` to `32` characters from `a-z`, `0-9`, and `-` with no leading, trailing, or double hyphen. Distinct `(app, stage)` pairs therefore never collide across `--` delimiters.

## Built-in provider limits

Built-in AWS and Cloudflare providers register these `NameRule` definitions:

| Resource kind | Max length |
| :--- | :--- |
| `aws/lambda/LambdaFunction` | `64` |
| `aws/lambda/LambdaIamRole` | `64` |
| `aws/lambda/LambdaLogGroup` | `512` |
| `aws/sqs/Queue` | `80` |
| `aws/apiGateway/Api` | `128` |
| `aws/eventBridge/EventBus` | `256` |
| `aws/eventBridge/rule` | `64` |
| `cloudflare/workers/WorkerScript` | `54` |
| `cloudflare/secrets-store/SecretsStoreSecret` | `255` |
| `cloudflare/tokens/AccountToken` | `120` |

AWS Lambda log groups use `param: "logGroupName"` with `prefix: "/aws/lambda/"`. SQS queues set `ending: ".fifo"` when `FifoQueue` is `true` and `""` otherwise. The other kinds use `FunctionName`, `RoleName`, `QueueName`, `Name`, or `ScriptName` with no prefix or ending. See [Physical Names Reference](../reference/physical-names.md) for the user-facing format rules.

## Assigning and filling names

`assign_names()` in `blood/packages/cli/engine.blood` loops through `kind.names`, reading `before.get_cloned(rule.param)` to reuse an existing name or calling `make_name()` when absent:

- For native providers where `kind.provider` is empty, `generated_name()` draws 4 random bytes from `std.sys.Random.bytes(4)` and formats `${body}-${hex}${rule.ending}`.
- For installed TypeScript providers, `make_name()` draws 4 random bytes and sends a `ProviderName` request containing `id`, `field`, `suffix`, and the original `raw` parameters to `Cloud.provider()`.

Every rule receives the original `raw` parameters so one generated name cannot alter the input used to compute another rule's ending. Once every rule finishes, `fill_names()` in `blood/packages/cli/recorded.blood` replaces every `{"~physicalName": field}` marker recursively inside arrays and objects, leaving `{"$unknown":"after-apply"}` if the named field is absent.

## Persistence and replacement

Before calling `Cloud.create()`, the engine writes the chosen name into the `Creating` record. If the API call times out or the process exits after the cloud creates the resource, the next deploy looks up that recorded name rather than generating a fresh random suffix and leaving an untracked duplicate.

An existing instance keeps its recorded name across updates. A create-first replacement calls `assign_names()` with an empty `before` map so the replacement receives a fresh suffix and coexists with the retired instance until dependents move and retirement cleans up the old key. See [Recovery](./recovery.md).

## Suffix versus instance hash

Both a generated physical name suffix and a plan `instanceHash` are 8-character lowercase hexadecimal strings, but they serve separate purposes:

| Value | Purpose |
| :--- | :--- |
| Physical name suffix | Random 4-byte hex string inside a cloud resource name |
| Plan instance hash | First 8 hex chars of SHA-256 over deployment and primary keys |

`instance_hash()` in `blood/packages/cli/overrides.blood` hashes `[deployment, [[keyName, keyValue], ...]]` where `deployment` is `"<app>:<stage>"` and primary keys are ordered by name. CLI overrides `--replace <id>@<hash>` and `--credential <id.name@hash=VAR>` match against `instanceHash` from the most recent plan.
