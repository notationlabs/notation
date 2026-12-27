# 1Password source

Notation Deploy declares 1Password secrets in Blood with `notation.one_password` and `notation.api_credential` (`blood/packages/notation/credentials.blood`), both of which emit `1password/secrets/OnePasswordSecret` resources. No Blood module spawns the 1Password CLI (`op`) directly. Read, prefetch, verification, and create-only writes execute in `@notation/1password` (`packages/1password/src/`) through the TypeScript credential bridge.

## Credential session bridge

When `plan`, `deploy`, or `watch` includes a `1password/secrets/OnePasswordSecret`, `run_with_credentials()` in `blood/packages/cli/main.blood` requires `--live` and opens `Credentials.Session` (`blood/packages/cli/credentials.blood`). Native Blood apps spawn `notation graph --sources`; TypeScript apps running on the Blood engine reuse the existing `Provider` stdio channel by wrapping requests in `{ op: "source", request }`.

```mermaid [1Password prefetch and load sequence]
sequenceDiagram
  participant B as Blood CLI (Credentials.Session)
  participant G as notation graph --sources
  participant P as @notation/1password
  participant O as op CLI
  B->>G: prefetch (independent sources)
  G->>P: group sources by vault and item
  P->>O: op item get (first item alone, 2s timer)
  O-->>P: JSON item (approval cached for session)
  par up to 8 concurrent calls
    P->>O: op item get (remaining items)
    O-->>P: JSON items
  end
  P-->>G: prefetched map + per-source failures
  B->>G: read (uses prefetched entry)
  B->>G: load (uses prefetched entry or refetches)
```

`prefetch_sources()` in `blood/packages/cli/credentials.blood` includes only source resources with empty `depends_on` and no unknown parameters. A source whose `reference` depends on another resource's output skips prefetch, so `read` and `loadCredential` each run `op item get` separately. `for_write()` calls `load_credential()` only for changed `$$credential` markers, and `scrub_fault()` redacts any echoed secret values from provider error messages.

## Running the `op` CLI

All invocations go through `runOp()` in `packages/1password/src/op.ts`, which executes `op item get <item> --vault=<vault> --format json`. It avoids `op read` because `op read` omits the item version, and avoids `op item list` because `op item get` resolves names directly and reports ambiguous titles with matching IDs.

- **Clean argument and stdio boundaries** – Arguments contain only item and vault names or IDs. Reads set `stdio: ["ignore", "pipe", "pipe"]` and inherit the parent environment unchanged so `op` chooses between the desktop app, `OP_SERVICE_ACCOUNT_TOKEN`, or `OP_CONNECT_HOST` with `OP_CONNECT_TOKEN`.
- **Windows `PATH` lookup** – On Windows, `opPath()` scans absolute entries in `PATH` for `op.exe` to prevent running an untrusted binary from the repository root.
- **No preflight probe** – Deploy never runs `op whoami` because that would trigger an extra desktop approval prompt. Missing `op` fails on `ENOENT` with the install URL.
- **Timeouts and scrubbing** – Calls time out after 120 seconds. Failed calls discard `stdout`, strip `[ERROR] <date> <time>` prefixes from `stderr`, and run `scrubSecretValues()`.

## Reference parsing and field matching

`parseReference()` in `packages/1password/src/reference.ts` accepts only `op://<vault>/<item>/[<section>/]<field>` references before invoking `op`:

- Rejects query attributes such as `?attribute=otp`, `?attribute=totp`, or `?ssh-format=openssh`.
- Rejects item names starting with `-` so `op` cannot interpret them as CLI flags.
- Requires 3 or 4 non-empty path segments after `op://`.

`decode()` in `packages/1password/src/items.ts` parses JSON and validates it through a Valibot schema that drops extra keys. Error messages are static strings because raw `JSON.parse` or schema issues can include secret values from stdout. `fetchItem()` records any `CONCEALED` field with length 8 or more for scrubbing; `toEntry()` records the referenced field's value at any length regardless of type, rejects `ARCHIVED` items, and rejects empty strings. `matchField()` matches sections and fields by either ID or label and lists available field references when ambiguous or missing.

## Prefetching and error scoping

`prefetchItems()` in `packages/1password/src/items.ts` groups sources by `[vault, item]` so multiple field references into one item execute a single `op item get`.

1. Fetches the first item alone because each concurrent `op` call started before desktop approval triggers its own prompt.
2. Starts a 2-second timer to emit `Waiting for 1Password. Approve the request in the 1Password app.` unless `OP_SERVICE_ACCOUNT_TOKEN` or `OP_CONNECT_HOST` is set.
3. Once the first call succeeds, fetches remaining items with at most 8 concurrent `op` processes.

| Error scope | Behavior |
| :--- | :--- |
| Single item or vault error | Attaches the error only to sources sharing that item and continues |
| Account or auth failure | Aborts prefetch and fails the command |

`ONE_ITEM_ERROR` matches stderr containing `isn't an item`, `isn't a vault`, or `More than one item matches`. Timeouts, invalid tokens, and unreadable JSON abort the entire prefetch. `withAdvice()` adds targeted guidance for `authorization timeout` (suggesting `OP_SERVICE_ACCOUNT_TOKEN`), ambiguous titles (suggesting item IDs), and missing items or vaults when using the desktop app (naming `OP_ACCOUNT` or the last signed-in account).

## Revision selection and load verification

`OnePasswordSecret` (`packages/1password/src/resources/onepassword-secret.ts`) returns one of two revision formats:

| Mode | Revision format |
| :--- | :--- |
| Tracking omitted | `version:<itemId>:<version>` |
| Tracking enabled | Tracked hash of the field value |

Tracking accepts `hmac` or `scrypt` and delegates to `trackRevision()` in `packages/std/src/track.ts`. See [Secrets Engine](./secrets-engine.md) for how source revisions drive downstream consumer diffs.

Because `op` cannot fetch historical item versions, `loadCredential` verifies that the live entry still matches the revision observed during `read`:

- Without `track`, editing any unrelated field on the item increments `version` and triggers a mismatch error. Deleting and recreating the item under the same title changes `id` and throws `ItemReplacedError`.
- With `track`, `loadCredential` recomputes `trackRevision()` over the fetched value and fails if it differs from state.

## Create-only writer and state bootstrap

`notation.api_credential` sets `writer: true` with `vault`, `title`, and `initialValue`, executing through `FrontEnd.deploy_stateless()` and `notation graph --blood-stateless` rather than normal credential source reads. Managed state stores also use `op` during bootstrap via `state deploy --blood-state` (`blood/packages/cli/shared_state.blood`), before normal app credential sources can run.

| Path | Execution mode |
| :--- | :--- |
| Secret source read | Prefetched, read, and loaded through `Credentials.Session` |
| API Credential writer | Created once through `notation graph --blood-stateless` |
| Managed state store token | Bootstrapped through `state deploy --blood-state` |

`ApiCredential` in `packages/1password/src/stateless/secrets.ts` rejects `/`, `?`, and line breaks in `vault` and `title`, rejects duplicate writers in the same collection, and calls `fetchEntry()` before evaluating `initialValue`. It proceeds only when `stderr` explicitly says the item is missing with `"<title>" isn't an item in the `. On Unix, `startOp()` pipes the JSON payload through `/bin/sh -c '/bin/cat | "$@"'` because `op item create -` recognizes a FIFO rather than a Node socket. Create failures discard `stdout` and `stderr`, and successful creates read the item back by title to verify its value.

Because duplicate-writer checks only cover one collection, concurrent initial deploys in separate processes can create duplicate item titles. Serialize the first deployment and see [1Password Sources](../providers/1password/sources.md) for bootstrap configuration.
