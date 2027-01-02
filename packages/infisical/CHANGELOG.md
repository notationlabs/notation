# @notation/infisical

## 0.46.0

### Patch Changes

- Updated dependencies [7e45222]
  - @notation/resource@0.46.0
  - @notation/std@0.46.0
  - @notation/utils@0.46.0

## 0.45.0

### Patch Changes

- Updated dependencies [72634d9]
  - @notation/resource@0.45.0
  - @notation/std@0.45.0
  - @notation/utils@0.45.0

## 0.44.0

### Patch Changes

- @notation/std@0.44.0
- @notation/resource@0.44.0
- @notation/utils@0.44.0

## 0.43.1

### Patch Changes

- @notation/std@0.43.1
- @notation/resource@0.43.1
- @notation/utils@0.43.1

## 0.43.0

### Patch Changes

- Updated dependencies [6d5a0a9]
- Updated dependencies [73444a8]
  - @notation/utils@0.43.0
  - @notation/resource@0.43.0
  - @notation/std@0.43.0

## 0.42.0

### Patch Changes

- @notation/std@0.42.0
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

### Patch Changes

- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [77681bf]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
- Updated dependencies [a4fa6f9]
- Updated dependencies [805b6ea]
- Updated dependencies [a4fa6f9]
- Updated dependencies [a4fa6f9]
- Updated dependencies [72038fd]
  - @notation/resource@0.41.0
  - @notation/std@0.41.0
  - @notation/utils@0.41.0

## 0.40.0

### Patch Changes

- Updated dependencies [74d0ea4]
- Updated dependencies [e037054]
  - @notation/resource@0.40.0
  - @notation/std@0.40.0
  - @notation/utils@0.40.0

## 0.39.1

### Patch Changes

- @notation/std@0.39.1
- @notation/resource@0.39.1
- @notation/utils@0.39.1

## 0.39.0

### Patch Changes

- @notation/resource@0.39.0
- @notation/std@0.39.0
- @notation/utils@0.39.0

## 0.38.0

### Patch Changes

- @notation/std@0.38.0
- @notation/resource@0.38.0
- @notation/utils@0.38.0

## 0.37.0

### Patch Changes

- Updated dependencies [ba443db]
  - @notation/resource@0.37.0
  - @notation/std@0.37.0
  - @notation/utils@0.37.0

## 0.36.0

### Minor Changes

- 97b31eb: Pass `secrets.Dotenv`, `secrets.ApiCredential` or `secrets.Secret` from the respective `/stateless` exports of `@notation/std`, `@notation/1password` or `@notation/infisical` to `stateStore` as `token`. The Cloudflare service contributes a generator through `StatelessSecret.contribute({ initialValue })`. Notation generates and saves a token only when both the store and the credential are missing. Pass a source's `.credentials.value` instead for read-only access.

  In a stateless app, use `initialValue` to initialise a missing credential from a generator or another credential. `secrets.Dotenv` also accepts `value` to follow changes to a source on each deploy. Stateless deployments now fetch fields from the same 1Password item together.

### Patch Changes

- Updated dependencies [97b31eb]
- Updated dependencies [97b31eb]
  - @notation/resource@0.36.0
  - @notation/std@0.36.0
  - @notation/utils@0.36.0

## 0.35.0

### Patch Changes

- Updated dependencies [db559b5]
  - @notation/resource@0.35.0
  - @notation/std@0.35.0
  - @notation/utils@0.35.0

## 0.34.0

### Patch Changes

- @notation/std@0.34.0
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
  - @notation/std@0.33.0
  - @notation/utils@0.33.0

## 0.32.1

### Patch Changes

- @notation/resource@0.32.1
- @notation/std@0.32.1
- @notation/utils@0.32.1

## 0.32.0

### Patch Changes

- Updated dependencies [99c1dac]
  - @notation/utils@0.32.0
  - @notation/std@0.32.0
  - @notation/resource@0.32.0

## 0.31.0

### Patch Changes

- @notation/std@0.31.0
- @notation/resource@0.31.0
- @notation/utils@0.31.0

## 0.30.0

### Patch Changes

- Updated dependencies [047890f]
- Updated dependencies [91cae50]
- Updated dependencies [91cae50]
  - @notation/resource@0.30.0
  - @notation/std@0.30.0
  - @notation/utils@0.30.0

## 0.29.0

### Patch Changes

- Updated dependencies [d657c95]
  - @notation/resource@0.29.0
  - @notation/std@0.29.0
  - @notation/utils@0.29.0

## 0.28.1

### Patch Changes

- @notation/std@0.28.1
- @notation/resource@0.28.1
- @notation/utils@0.28.1

## 0.28.0

### Patch Changes

- @notation/std@0.28.0
- @notation/resource@0.28.0
- @notation/utils@0.28.0

## 0.27.1

### Patch Changes

- @notation/std@0.27.1
- @notation/resource@0.27.1
- @notation/utils@0.27.1

## 0.27.0

### Patch Changes

- @notation/resource@0.27.0
- @notation/std@0.27.0
- @notation/utils@0.27.0

## 0.26.0

### Patch Changes

- Updated dependencies [5436b53]
- Updated dependencies [c8f08a2]
  - @notation/resource@0.26.0
  - @notation/std@0.26.0
  - @notation/utils@0.26.0

## 0.25.0

### Patch Changes

- Updated dependencies [cf72708]
  - @notation/resource@0.25.0
  - @notation/std@0.25.0
  - @notation/utils@0.25.0

## 0.24.1

### Patch Changes

- Updated dependencies [99eb8e8]
- Updated dependencies [02ee5cd]
  - @notation/utils@0.24.1
  - @notation/resource@0.24.1
  - @notation/std@0.24.1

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
- Updated dependencies [cfd0daf]
  - @notation/resource@0.24.0
  - @notation/utils@0.24.0
  - @notation/std@0.24.0

## 0.23.0

### Patch Changes

- Updated dependencies [d1b66f5]
  - @notation/core@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [524adee]
  - @notation/core@0.22.0

## 0.21.0

### Patch Changes

- @notation/core@0.21.0

## 0.20.0

### Minor Changes

- a9e3fe4: New package, part 3 of RFC 0017. `infisical({ projectId, environment, path })` from `@notation/infisical/sources` gives secrets their values from one folder of an Infisical project.

  - `environment` is an environment slug, or a function of the stage that returns one. `path` defaults to `/`. `siteUrl` defaults to `INFISICAL_DOMAIN`, and then to `https://app.infisical.com`.
  - The source lists the folder once in each plan or deploy, through `GET /api/v4/secrets`, and answers every key from that response. Secret references are expanded. Imported secrets, subfolders and personal overrides aren't read.
  - A key's version is the secret's ID and its Infisical version, so a secret is written to its store when it changes in Infisical. A secret whose value references another secret has no version, because its Infisical version doesn't change when the referenced secret changes. It is written on every deploy, like a secret from `env` or `dotenv`.
  - It logs in with `INFISICAL_TOKEN`, or with `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID` and `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET` through universal auth, or with `INFISICAL_IDENTITY_ID` through OIDC auth. The OIDC token is `INFISICAL_JWT`, or a token requested from GitHub Actions. `INFISICAL_OIDC_AUDIENCE` sets the audience of GitHub's token.

### Patch Changes

- Updated dependencies [a9e3fe4]
  - @notation/core@0.20.0
