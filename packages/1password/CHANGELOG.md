# @notation/1password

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

- 72038fd: Stateful deployments check the lock before provider changes, including AWS retries through the Smithy Node transport, Docker builds, logins and pushes, and guarded 1Password creates. If another deployment takes the lock, requests already sent can still succeed. Check the affected resources before retrying. Stateless deploys take no lock.

  For custom providers, the reconciler checks global `fetch` requests except GET and HEAD and rejects automatic redirects on writes. With other clients, call `beforeChange` from `@notation/resource` and await it before each write attempt. For internal retries, pass the signal from `changeSignal` after the check.

  Hosts can install callbacks with `setBeforeChange` or scope checks to an operation with `guardChanges` from `@notation/reconciler`. Custom `DeploymentHoldLease` implementations must provide `renew` and `changeSignal`. Stopping a lease invalidates it locally.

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

### Minor Changes

- d657c95: A new package, `@notation/1password`, with one source, `OnePasswordSecret`. It takes an `op://` secret reference, and has one credential, `value`. It reads items with the 1Password CLI, `op`, which must be installed, and which signs in with the desktop app, a service account or a Connect server.

  - Plan and deploy fetch the items at the start, before any resource changes: the first item in one call, alone, and the others at most eight at a time. A shell with no approval shows one prompt. This covers each source that depends on no other resource and whose params are known. The other sources fetch their items in their own `read`.
  - The revision is the item's ID and version. `track: "hmac"` or `track: "scrypt"` makes it a hash of the field's value instead.
  - A reference with a query attribute, such as `?attribute=otp`, or an item name that starts with `-`, fails in the constructor.
  - The package exports `OnePasswordError` and `ItemReplacedError`.

### Patch Changes

- Updated dependencies [d657c95]
  - @notation/resource@0.29.0
  - @notation/std@0.29.0
  - @notation/utils@0.29.0
