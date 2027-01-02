# @notation/std

## 0.46.0

### Patch Changes

- Updated dependencies [e12fd29]
- Updated dependencies [78ac7d1]
- Updated dependencies [8cacdee]
- Updated dependencies [7e45222]
- Updated dependencies [60a39d2]
  - @notation/core@0.46.0
  - @notation/resource@0.46.0
  - @notation/utils@0.46.0

## 0.45.0

### Patch Changes

- Updated dependencies [72634d9]
- Updated dependencies [4b14242]
  - @notation/resource@0.45.0
  - @notation/core@0.45.0
  - @notation/utils@0.45.0

## 0.44.0

### Patch Changes

- Updated dependencies [cda7995]
  - @notation/core@0.44.0
  - @notation/resource@0.44.0
  - @notation/utils@0.44.0

## 0.43.1

### Patch Changes

- Updated dependencies [1cf1b76]
  - @notation/core@0.43.1
  - @notation/resource@0.43.1
  - @notation/utils@0.43.1

## 0.43.0

### Patch Changes

- Updated dependencies [6d5a0a9]
- Updated dependencies [73444a8]
  - @notation/utils@0.43.0
  - @notation/resource@0.43.0
  - @notation/core@0.43.0

## 0.42.0

### Patch Changes

- Updated dependencies [ce7c99e]
  - @notation/core@0.42.0
  - @notation/resource@0.42.0
  - @notation/utils@0.42.0

## 0.41.0

### Minor Changes

- a4fa6f9: **A deploy that deletes data now needs your approval.** This can stop a CI job that worked before. `deploy` lists what would be lost, such as the messages in a queue, and asks. If it can't ask, it changes nothing, exits with code 3 and prints a command with `--approve <code>`. The code approves only that list, for that app and stage. `notation destroy` works in the same way, and asks before it deletes anything.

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

- a4fa6f9: Every resource ID now starts with its provider and product. `sqs-queue:orders` is `aws:sqs-queue:orders`, and a KV namespace with the ID `orders` is `cloudflare:kv-namespace:orders`. Resources of different providers or types can now have the same name in your code.

  The first deploy or destroy renames the IDs in the state. It doesn't change or replace any resource. After that, an earlier version of the CLI refuses to work with the app. Its error message says to destroy the stack. Don't do that. Upgrade the CLI instead.

  Use the new IDs in `--replace`, `--credential` and `--override-loss-protection`, and in scripts that read JSON output.

  If you share state, update the CLI on every machine and CI job before the first deploy with this version.

  If you run your own dispatcher with the embedded runtime, a worker on this version can continue an execution that version 0.40 started. See the note about that.

### Patch Changes

- 77681bf: When a generated credential can't be saved because the project isn't in a Git repository, the error now says to run `git init`.
- 72038fd: Notation redacts known credential values from source notices and warnings before displaying or recording them. Keep secrets out of diagnostics because Notation can only redact values it knows. If Notation cannot verify that Git ignores a generated dotenv file, it now explains when to initialise a repository.
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [805b6ea]
- Updated dependencies [a4fa6f9]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
  - @notation/core@0.41.0
  - @notation/resource@0.41.0
  - @notation/utils@0.41.0

## 0.40.0

### Patch Changes

- Updated dependencies [74d0ea4]
- Updated dependencies [e037054]
  - @notation/core@0.40.0
  - @notation/resource@0.40.0
  - @notation/utils@0.40.0

## 0.39.1

### Patch Changes

- Updated dependencies [7a55602]
  - @notation/core@0.39.1
  - @notation/resource@0.39.1
  - @notation/utils@0.39.1

## 0.39.0

### Patch Changes

- @notation/core@0.39.0
- @notation/resource@0.39.0
- @notation/utils@0.39.0

## 0.38.0

### Patch Changes

- Updated dependencies [34fbf20]
  - @notation/core@0.38.0
  - @notation/resource@0.38.0
  - @notation/utils@0.38.0

## 0.37.0

### Patch Changes

- Updated dependencies [ba443db]
  - @notation/core@0.37.0
  - @notation/resource@0.37.0
  - @notation/utils@0.37.0

## 0.36.0

### Minor Changes

- 97b31eb: Set `state: false` in `notation.config.ts` to run `notation deploy` without a state store. Import resources from `@notation/std/stateless` and `@notation/cloudflare/stateless` to deploy files, Workers and KV directly against live provider state. Embedded callers can use `deployStatelessApp`.

  Run only one deployment at a time against the same resources. Stateless deployments take no lock and leave resources in place when you remove them from code.

- 97b31eb: Pass `secrets.Dotenv`, `secrets.ApiCredential` or `secrets.Secret` from the respective `/stateless` exports of `@notation/std`, `@notation/1password` or `@notation/infisical` to `stateStore` as `token`. The Cloudflare service contributes a generator through `StatelessSecret.contribute({ initialValue })`. Notation generates and saves a token only when both the store and the credential are missing. Pass a source's `.credentials.value` instead for read-only access.

  In a stateless app, use `initialValue` to initialise a missing credential from a generator or another credential. `secrets.Dotenv` also accepts `value` to follow changes to a source on each deploy. Stateless deployments now fetch fields from the same 1Password item together.

### Patch Changes

- Updated dependencies [97b31eb]
- Updated dependencies [97b31eb]
- Updated dependencies [97b31eb]
  - @notation/core@0.36.0
  - @notation/resource@0.36.0
  - @notation/utils@0.36.0

## 0.35.0

### Patch Changes

- Updated dependencies [db559b5]
  - @notation/resource@0.35.0
  - @notation/core@0.35.0
  - @notation/utils@0.35.0

## 0.34.0

### Patch Changes

- @notation/core@0.34.0
- @notation/resource@0.34.0
- @notation/utils@0.34.0

## 0.33.0

### Patch Changes

- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
  - @notation/resource@0.33.0
  - @notation/core@0.33.0
  - @notation/utils@0.33.0

## 0.32.1

### Patch Changes

- @notation/core@0.32.1
- @notation/resource@0.32.1
- @notation/utils@0.32.1

## 0.32.0

### Patch Changes

- Updated dependencies [99c1dac]
  - @notation/utils@0.32.0
  - @notation/core@0.32.0
  - @notation/resource@0.32.0

## 0.31.0

### Patch Changes

- Updated dependencies [2fac64b]
  - @notation/core@0.31.0
  - @notation/resource@0.31.0
  - @notation/utils@0.31.0

## 0.30.0

### Patch Changes

- Updated dependencies [047890f]
- Updated dependencies [54814df]
- Updated dependencies [91cae50]
- Updated dependencies [91cae50]
  - @notation/resource@0.30.0
  - @notation/core@0.30.0
  - @notation/utils@0.30.0

## 0.29.0

### Patch Changes

- Updated dependencies [d657c95]
  - @notation/resource@0.29.0
  - @notation/core@0.29.0
  - @notation/utils@0.29.0

## 0.28.1

### Patch Changes

- Updated dependencies [b20b20f]
  - @notation/core@0.28.1
  - @notation/resource@0.28.1
  - @notation/utils@0.28.1

## 0.28.0

### Patch Changes

- Updated dependencies [b9606bb]
  - @notation/core@0.28.0
  - @notation/resource@0.28.0
  - @notation/utils@0.28.0

## 0.27.1

### Patch Changes

- @notation/core@0.27.1
- @notation/resource@0.27.1
- @notation/utils@0.27.1

## 0.27.0

### Patch Changes

- @notation/core@0.27.0
- @notation/resource@0.27.0
- @notation/utils@0.27.0

## 0.26.0

### Patch Changes

- Updated dependencies [fec8033]
- Updated dependencies [5436b53]
- Updated dependencies [c8f08a2]
  - @notation/core@0.26.0
  - @notation/resource@0.26.0
  - @notation/utils@0.26.0

## 0.25.0

### Patch Changes

- Updated dependencies [cf72708]
  - @notation/resource@0.25.0
  - @notation/core@0.25.0
  - @notation/utils@0.25.0

## 0.24.1

### Patch Changes

- Updated dependencies [99eb8e8]
- Updated dependencies [02ee5cd]
  - @notation/utils@0.24.1
  - @notation/resource@0.24.1
  - @notation/core@0.24.1

## 0.24.0

### Minor Changes

- cfd0daf: The old secret sources are removed. Declare a source from `@notation/std/resources` (`sources.Env`, `sources.Dotenv`) or `@notation/infisical/resources` (`InfisicalSecret`) in their place, and pass `source.credentials.value` to the resource that takes the value.

  - `@notation/std`: the `@notation/std/sources` entry point, with `env`, `dotenv` and `getValue`, and the `sources.SourceValue` resource are removed.
  - `@notation/infisical`: the `@notation/infisical/sources` entry point, with `infisical()`, is removed.
  - `@notation/core`: `Source`, `SourceContext`, `declareSecret`, the secret context (`runWithSecretContext`, `secretContext`), `PROMPT_SOURCE`, `SecretPrompt`, `setSecret`, `deleteSecret` and the `promptSecret` option of `deployApp` are removed. `Redacted` and scrubbing stay.
  - `@notation/resource`: `scopedPhysicalName` is removed.
  - CLI: `notation secret set`, `notation secret delete` and `--prompt-secrets` are removed. Deploy no longer asks for a secret's value on the terminal, and `watch` gives its deploys no stdin.
  - `--replace` refuses only a credential source as a source. A resource with no primary key is no longer treated as one.

- cfd0daf: `@notation/std/resources` exports the sources `sources.Env`, which takes `key`, and `sources.Dotenv`, which takes `path` and `key`. `@notation/infisical/resources` exports `InfisicalSecret`, which takes `projectId`, `environment`, `path` and `key`. Each has one credential, `value`, which another resource takes through `source.credentials.value`.

  - The revision of `Env` and `Dotenv` is the deploy's execution ID, so every resource that takes the value is written on every deploy.
  - The revision of `InfisicalSecret` is `version:<id>:<version>`, and `loadCredential` reads that version. A secret that refers to another secret has `exec:<execution ID>` as its revision. `loadCredential` fails for a revision in another format. The source also reads a secret imported into the folder; Infisical returns only the current version of an imported secret, so `loadCredential` fails when it was edited after deploy read it. Plan reads each secret with and without its references expanded to find out which case applies. `loadCredential` fails with `SecretReplacedError` when the secret was deleted and added again after deploy read it.
  - `track: "scrypt"` or `track: "hmac"` makes the revision a hash of the value, salted with the app, the stage and the source's ID. `"hmac"` needs a key in `NOTATION_TRACK_KEY`. `"scrypt"` is for generated values only. With `track`, a source whose value is not set keeps the revision in state and warns, and fails when state has no revision. With `track: "hmac"`, plan and deploy fail without `NOTATION_TRACK_KEY`, whether or not the value is set. `loadCredential` fails when the value's hash is not the revision.
  - `loadCredential` fails for an empty value.

### Patch Changes

- Updated dependencies [cfd0daf]
- Updated dependencies [386a2a9]
- Updated dependencies [8e240be]
- Updated dependencies [cfd0daf]
- Updated dependencies [386a2a9]
  - @notation/core@0.24.0
  - @notation/resource@0.24.0
  - @notation/utils@0.24.0

## 0.23.0

### Patch Changes

- Updated dependencies [d1b66f5]
- Updated dependencies [eddbf36]
  - @notation/core@0.23.0
  - @notation/resource@0.23.0
  - @notation/utils@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [524adee]
- Updated dependencies [27ddfb5]
  - @notation/core@0.22.0
  - @notation/resource@0.22.0
  - @notation/utils@0.22.0

## 0.21.0

### Patch Changes

- Updated dependencies [c290823]
- Updated dependencies [ce4a9e1]
  - @notation/resource@0.21.0
  - @notation/core@0.21.0
  - @notation/utils@0.21.0

## 0.20.0

### Minor Changes

- a9e3fe4: Secrets take their values from sources, part 2 of RFC 0017. Notation writes a secret's value to its store, and never records the value.

  - `secret({ id, source, key })` from `@notation/cloudflare/secrets-store` takes its value from a source. `@notation/std/sources` exports `env`, which reads `process.env`, and `dotenv(path)`, which reads a `.env` file relative to the project root. `source` and `key` are given together. Each secret with a source has a `SourceValue` resource, `value:<id>`, which records the secret's id, the source's name, the key and a version. `env` and `dotenv` have no versions, so their secrets are written on every deploy. A source's `version` may return `undefined` for one key, which is then written on every deploy too. Plan and deploy fail when the source doesn't have the key.
  - A secret without a source takes its value from a hidden prompt, when deploy creates it. With no terminal, or with `--json`, deploy fails with the command that sets the secret. `notation watch` asks at each deploy that needs the value. Plan never asks, and notes that deploy will. A secret without a source that already exists is recorded without asking.
  - `notation secret set <id>` writes a secret's value, read from a hidden prompt or from stdin. `notation secret delete <id>` deletes a secret, and needs `--yes` without a terminal. Both refuse an API token's secret.
  - `SecretsStoreSecret` now requires `ValueFrom`, and its create and update write the value.
  - `Redacted` from `@notation/core` holds a secret value. Turning it into a string or JSON throws, and `console.log` prints `Redacted(<hidden>)`. A source implements the `Source` interface from `@notation/std/sources`, and a resource reads a value with `getValue(id)`.
  - The reconciler removes every secret value that the process read from the errors of operations before it records them, and the CLI removes them from the error that it prints when a command fails.

### Patch Changes

- Updated dependencies [aa8eea2]
- Updated dependencies [a9e3fe4]
  - @notation/resource@0.20.0
  - @notation/core@0.20.0
  - @notation/utils@0.20.0

## 0.19.0

### Patch Changes

- Updated dependencies [3628aa5]
- Updated dependencies [19036ae]
- Updated dependencies [e41a52e]
  - @notation/resource@0.19.0
  - @notation/core@0.19.0
  - @notation/utils@0.19.0

## 0.18.0

### Patch Changes

- Updated dependencies [968e03d]
  - @notation/resource@0.18.0
  - @notation/core@0.18.0
  - @notation/utils@0.18.0

## 0.17.0

### Minor Changes

- e4f4157: `resource()` now requires `provider`, the name of the package that exports the resource class. Each state record stores it, so that deploy and destroy can delete a record whose type is no longer in code.

  ```ts
  const queue = resource<QueueSchema>({
    type: "aws/sqs/Queue",
    provider: "@notation/aws/resources",
  });
  ```

  This breaks every resource class outside this repository: a class without `provider` fails type checking.

  - A provider is a package or a package subpath that exports resource classes, or namespaces of them. Its entry has a `default` condition in `exports`, so that it can be resolved with `require` conditions. `@notation/aws/resources` and `@notation/std/resources` do both.
  - `planApp`, `deployApp` and `destroyApp` in `@notation/core` load the provider packages of the state records whose type has no class in code. A package that can't be resolved or that throws on import is skipped with a `reconciler.provider.load-failed` warning, and its records stay in state.
  - Before, an orphan whose type was no longer in code was left in place. Deploy now deletes it through the class of its provider package. This removes the limit on renaming an EventBridge bus in the deploy that removes its last rule.
  - A resource whose ID is that of a state record of another type fails plan, deploy and destroy with `ResourceTypeChangedError`, before any change. A provider that changes a resource's type must give it a new ID.
  - State written by an earlier version is not supported, as its records have no `provider`. Destroy the stack with the earlier version before you upgrade.

- 1cce9df: The AWS resource classes move from `@notation/aws.iac` to `@notation/aws/resources`. The standard resource classes move from `@notation/std.iac` to `@notation/std/resources`. `@notation/aws.iac` and `@notation/std.iac` are no longer published.

  ```ts
  import { lambda, sqs } from "@notation/aws/resources";
  import { fs } from "@notation/std/resources";
  ```

  - A provider is a package or a package subpath, such as `@notation/aws/resources`. Deploy and destroy register each resource class among the entry's exports and among the values of each exported namespace, if the class declares that provider. Other exports are ignored.
  - A provider name can contain only letters, digits, `_`, `.`, `~` and `-`, with `@` before a scope and `/` between segments. A segment can't start with a dot.
  - `resourceClasses` is removed from both packages, and `resourceClassesIn` is removed from `@notation/resource`.
  - `@notation/aws/shared` is removed. The handler types, such as `ApiGatewayHandler`, `SqsHandler` and `APIGatewayJWTProxyEventV2`, are exported from `@notation/aws/lambda`. `AwsResourceGroup` is no longer exported.

- 6cec012: Every schema item has a required `value` validator (RFC 0006). It can be any Standard Schema, such as a valibot, Zod, ArkType or Effect schema. The engine calls only `~standard.validate`.

  ```ts
  MaxSessionDuration: {
    propertyType: "param",
    presence: "optional",
    value: v.number(),
  },
  ```

  The validator's output type is the field's type, and TypeScript checks it against the API schema's type for the field. `value` replaces `valueType`, and `typed` is removed.

  The engine validates config when a resource is declared, known params at plan, known params before deploy changes anything, each resource's full params just before its operation, and every `create` and `read` result. An invalid value raises `ValueValidationError`, which names the resource, the field and the call site that declared the resource. A malformed read fails the plan or deploy. A value that holds an unknown, such as a policy document with one output ARN, is validated with the unknown in place, and only the issues that the unknown could cause are dropped.

  The engine also raises `SchemaStructureError` when params hold a field that is not a param, when `create` returns a field that is not computed, when params leave out a required param, or when a required computed field is missing after create or update. A later deploy that finds the output missing from the record reads the resource again, and fails while the output is still missing.

  The resources in `@notation/aws/resources` now reject values that AWS would reject: a value not in the SDK's list for an enum field, an SQS queue attribute outside its range, a `TimeoutInMillis` that is not an integer, and a role policy document that does not follow the IAM policy grammar. `InvocationType` is removed from `LambdaApiPermission` and `LambdaEventBridgeRulePermission`, because `AddPermission` does not accept it and the SDK dropped it.

  Known limit: string-union fields are checked against the SDK's list of values. A value that AWS adds after the pinned SDK version, such as a new Lambda runtime, fails validation. A read that returns such a value fails the plan. It also fails every deploy of the stack, including a deploy with no changes, because drift detection reads each unchanged resource. This lasts until the SDK is bumped, or until RFC 0009 makes malformed reads recoverable. Destroy still works, because delete does not read.

### Patch Changes

- ae3d823: The packages are built with tsdown instead of tsup. The entry points and their types are at the same paths. Shared code sits in chunks with different names, and imports of Node built-ins keep their `node:` prefix. The `@notation/aws` entry points now share chunks instead of each bundling its own copy, so they share module state.
- 3fefade: `@notation/aws`, `@notation/std`, `@notation/resource` and `@notation/utils` declare `"sideEffects": false`. A bundler can now drop these packages from a Lambda bundle when the runtime code doesn't use them.

  `@notation/aws/resources` constructs each AWS SDK client when it is first used, not when the module loads. `@notation/aws/resources` and `@notation/std/resources` import the project path helpers from the new `@notation/core/paths` subpath, so they no longer load the deploy engine, esbuild, pino and yieldstar.

  The starter template sets `"types": ["node"]` and installs `@types/node`. It used to get the Node types through `@notation/core`.

- Updated dependencies [ae3d823]
- Updated dependencies [614ce3f]
- Updated dependencies [ce76cd5]
- Updated dependencies [ce76cd5]
- Updated dependencies [d93d65a]
- Updated dependencies [d00b769]
- Updated dependencies [9d669fc]
- Updated dependencies [35206ce]
- Updated dependencies [8839f28]
- Updated dependencies [f490162]
- Updated dependencies [e9da750]
- Updated dependencies [e4f4157]
- Updated dependencies [f490162]
- Updated dependencies [7eb8766]
- Updated dependencies [1cce9df]
- Updated dependencies [ce76cd5]
- Updated dependencies [3fefade]
- Updated dependencies [ce76cd5]
- Updated dependencies [121442b]
- Updated dependencies [4776f9f]
- Updated dependencies [6cec012]
- Updated dependencies [f490162]
  - @notation/core@0.17.0
  - @notation/resource@0.17.0
  - @notation/utils@0.17.0

## 0.16.0

### Minor Changes

- 7d01d51: Migrate the durable runtime to yieldstar 0.8.2.

  - `--execution-id` now reports the recorded error for a `failed` execution instead of replaying it. Start a new deploy to recover.
  - When the workflow throws, the execution releases its deployment hold.
  - The reconciler keeps the properties of a `create` or `read` result that the schema declares. A `Date`, `Map`, `Set` or `bigint` is recorded as it is. A `Buffer` or other class instance fails the step with `WorkflowValueError` (`INVALID_STEP_VALUE`).
  - Databases, executions and tables from yieldstar 0.5 are not migrated.
  - Each create attempt runs as a yieldstar `step.effect`. When the outcome of an attempt is unknown, the reconciler looks the resource up before it calls `create` again. The outcome is unknown after the process stops between `create` and the recorded result, or when `create` throws `ResourceCreationUnknownError`. Create attempt step keys change from `*:create:remote:attempt:<n>` to `*:create:remote:effect:<n>`.

  `@notation/resource` and `@notation/state`:

  - `defineOperations` takes an optional `find(params, token)`. `create` throws the new `ResourceCreationUnknownError` when it cannot tell whether the provider made the resource. `create` receives the attempt's token as its third argument. `Resource.keyOf(output)` returns the key that `output` gives.
  - `DurableValue`, `DurableObject` and `Durable<T>` describe the values the reconciler records. `Resource.toResult` keeps the properties of a provider result that the schema declares.
  - A provider that returns a `Buffer` does not compile. `StateNode` holds durable values, and `ResourceOperationPendingError.callbackContext` is a `DurableObject`.

  `@notation/std.iac` and `@notation/aws.iac`:

  - The Zip and File outputs replace `file` with `fileSha256`.
  - The Lambda's `Code` param is replaced by `CodeFilePath`.
  - The Lambda's `CodeSha256` param holds a base64 SHA-256 of the uploaded bytes instead of a hex SHA-256 of the source. Drift detection no longer reports every Lambda. On the first deploy after the upgrade, each Lambda uploads its code once.
  - An API Gateway API is tagged `notation:create-token` with a hash of its create token, and its read leaves the tag out of `Tags`. A Lambda function gets the same tag. After a create with an unknown outcome, the API is found by the tag, a route by its route key, and a Lambda function by its name and the tag. A function with the same name and without the tag fails the create instead of being taken over. An API, route or Lambda create that times out, loses its connection or gets a server error is looked up instead of failing the deploy.
  - An API Gateway integration or authorizer cannot be looked up. After a create with an unknown outcome, the next deploy can create a second one that Notation does not record or delete. See the API Gateway docs.

### Patch Changes

- Updated dependencies [19a9d2e]
- Updated dependencies [7d01d51]
  - @notation/resource@0.16.0
  - @notation/core@0.16.0
  - @notation/utils@0.16.0

## 0.15.0

### Minor Changes

- 4fe4451: Paths are now relative to the project root (the nearest directory with a package.json, starting from the working directory), not the working directory. This covers deployment IDs, Lambda IDs, build output, the state database and the files that file and zip resources read. You can run the CLI from any folder inside the project and get the same result.

  This is a breaking change. Deployment IDs used to be absolute paths, so Notation will not find the state of existing deployments. Destroy them before upgrading, or redeploy and delete the old resources by hand.

### Patch Changes

- Updated dependencies [bddd9f8]
- Updated dependencies [18c2b4c]
- Updated dependencies [83f0de1]
- Updated dependencies [16a0209]
- Updated dependencies [425f8ba]
- Updated dependencies [b290eb1]
- Updated dependencies [4fe4451]
- Updated dependencies [7a90e6b]
- Updated dependencies [6508511]
- Updated dependencies [6943418]
  - @notation/resource@0.15.0
  - @notation/core@0.15.0
  - @notation/utils@0.15.0

## 0.14.0

### Patch Changes

- Updated dependencies [9afdb3c]
  - @notation/resource@0.14.0
  - @notation/core@0.14.0
  - @notation/utils@0.14.0

## 0.13.0

### Minor Changes

- f7e9186: A resource `read` now returns the remote object or throws the tagged `ResourceNotFoundError`. Operations that have started but not settled throw `ResourceOperationPendingError` with their retry delay and optional callback context. The reconciler follows those explicit instructions instead of guessing retry behaviour from provider errors or call-site context.

### Patch Changes

- Updated dependencies [b7119a8]
- Updated dependencies [f7e9186]
  - @notation/core@0.13.0
  - @notation/resource@0.13.0
  - @notation/utils@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies
  - @notation/core@0.12.0
  - @notation/resource@0.12.0

## 0.11.1

### Patch Changes

- Hide large buffers from state file
- Updated dependencies
  - @notation/core@0.11.1

## 0.11.0

### Patch Changes

- @notation/core@0.11.0

## 0.10.0

### Minor Changes

- Fix package versions

### Patch Changes

- Updated dependencies
  - @notation/core@0.10.0

## 0.6.1

### Patch Changes

- Updated dependencies
  - @notation/core@0.6.1

## 0.6.0

### Minor Changes

- Support externally managed lambda modules

## 0.5.0

### Minor Changes

- 2a6fc59: Add optional JWT authorizer config to route resource

### Patch Changes

- Updated dependencies [2a6fc59]
  - @notation/core@0.6.0

## 0.4.3

### Patch Changes

- Updated dependencies
  - @notation/core@0.5.1

## 0.4.2

### Patch Changes

- Updated dependencies [5debdd1]
  - @notation/core@0.5.0

## 0.4.1

### Patch Changes

- Removed dev artifacts from dist
- Updated dependencies
  - @notation/core@0.4.1

## 0.4.0

### Minor Changes

- Stateful deployments

### Patch Changes

- Updated dependencies
  - @notation/core@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies [b75f89b]
  - @notation/core@0.3.1

## 0.3.0

### Minor Changes

- Prepare for release

### Patch Changes

- Updated dependencies
  - @notation/core@0.3.0
