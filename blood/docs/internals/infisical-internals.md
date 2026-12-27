# Infisical source

Notation Deploy declares Infisical secrets in Blood with `notation.infisical` and `notation.infisical_secret` (`blood/packages/notation/credentials.blood`), which emit `infisical/secrets/InfisicalSecret` resources. No Blood module calls the Infisical HTTP API directly. Both engines execute secret reads, writes, and verification through `@notation/infisical` (`packages/infisical/src/`) so switching engines preserves identical credential revisions.

## Credential session bridge

When `run_with_credentials()` in `blood/packages/cli/main.blood` sees a credential source during `plan`, `deploy`, or `watch`, it requires `--live` and opens `Credentials.Session` (`blood/packages/cli/credentials.blood`). For a native Blood app, `open_sources()` spawns `notation graph --sources`. When running a TypeScript app on the Blood engine (`Cloud.from_graph()` is true), `source_request()` forwards `{ op: "source", request }` over the existing `Provider` stdio channel instead of spawning a second process.

```mermaid [Infisical credential session flow]
sequenceDiagram
  participant B as Blood CLI (Credentials.Session)
  participant G as notation graph --sources
  participant I as @notation/infisical
  participant A as Infisical REST API
  B->>G: prefetch (independent sources)
  B->>G: read (id, params, record, plan)
  G->>I: cachedAccessToken() + getSecret()
  I->>A: GET /api/v4/secrets/{key}
  A-->>I: secret id, version, value
  I-->>G: revision (version / exec / hash)
  G-->>B: SourceChange (decision, output)
  B->>G: load (marker for changed write)
  G->>I: loadCredential() verification
  I->>A: GET /api/v4/secrets/{key}
  A-->>I: secret value
  G-->>B: plaintext value (in-memory only)
```

`for_write()` in `blood/packages/cli/credentials.blood` invokes `load_credential()` only when a consumer binding's `$$credential` marker differs from `previous`. Unchanged bindings stay as markers or are inherited by the provider. If a cloud API echoes an invalid secret in its error text, `scrub_fault()` replaces both the raw and JSON-escaped strings with `[redacted]`.

## API configuration and authentication

`siteUrl()` in `packages/infisical/src/api.ts` defaults `INFISICAL_DOMAIN` to `https://app.infisical.com`, trims trailing slashes, and strips a trailing `/api` suffix while preserving non-`/api` path prefixes. `request()` enforces a 30-second timeout via `AbortSignal.timeout`. Non-2xx responses throw `InfisicalApiError` populated from `body.message` when present or trimmed response text otherwise.

`cachedAccessToken(site)` in `packages/infisical/src/auth.ts` checks three credential tiers in order:

| Tier | Source and behavior |
| :--- | :--- |
| Direct token | Returns `INFISICAL_TOKEN` immediately without a login call or cache entry |
| Universal Auth | Posts client ID and secret to `/api/v1/auth/universal-auth/login` |
| OIDC Auth | Posts `identityId` and CI JWT to `/api/v1/auth/oidc-auth/login` |

In Universal Auth, setting only one of `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID` or `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET` fails immediately. In OIDC Auth, `oidcToken()` reads `INFISICAL_JWT` first, or requests a token from `ACTIONS_ID_TOKEN_REQUEST_URL` using `ACTIONS_ID_TOKEN_REQUEST_TOKEN` and optional `INFISICAL_OIDC_AUDIENCE`.

The `logins` map caches tokens in the Node child process keyed by `[site, clientId, clientSecret, identityId, jwt]`. Storing `{ token, expiresAt: Infinity }` synchronously before awaiting `login(site)` deduplicates concurrent logins into one HTTP call. On success, `expiresAt` is set to half the reported `expiresIn` duration (defaulting to 600 seconds when omitted). On failure, the entry is removed so later calls retry.

## Secret retrieval wire contract

`findSecret()` and `getSecret()` in `packages/infisical/src/resources/client.ts` issue `GET /api/v4/secrets/<encoded key>` with a fixed query contract:

| Parameter | Value |
| :--- | :--- |
| `projectId` | Configured Infisical project ID |
| `environment` | Environment slug such as `prod` |
| `secretPath` | Normalized folder path with leading slash and no trailing slash |
| `type` | Fixed to `shared` to exclude personal user overrides |
| `viewSecretValue` | Fixed to `true` |
| `expandSecretReferences` | `true` or `false` depending on the probe or load |
| `includeImports` | Fixed to `true` so imported secrets resolve |
| `version` | Included only when `loadCredential` pins a static version |

`findSecret()` returns `undefined` only when an HTTP 404 body explicitly reports `Secret not found` or `Secret with name '<key>' not found`. Missing folders, authorization failures, and `secretValueHidden: true` responses abort the deploy. Empty secret values also fail immediately.

## Revision selection and load verification

`InfisicalSecret` in `packages/infisical/src/resources/infisical-secret.ts` separates revision discovery during `read` from plaintext retrieval during `loadCredential`. The Blood declaration sends `projectId`, `environment`, `path`, `key`, and optional `track` across the bridge; the engine receives one of three revision forms:

| Condition | Revision format |
| :--- | :--- |
| Tracking enabled | Tracked hash of the expanded value |
| Stored and expanded text match | `version:<id>:<version>` |
| Reference expansion changes the text | `exec:<executionId>` |

Tracking accepts `hmac` or `scrypt` and delegates to `trackRevision()` in `packages/std/src/track.ts`. See [Infisical Sources](../providers/infisical/sources.md) for choosing a tracking mode.

When `track` is unset, Infisical's API does not report whether a secret contains `${...}` references. `read` therefore issues two `getSecret()` requests in parallel with `expandSecretReferences` set to `false` and `true`. If the values match, `read` pins both `id` and `version` because a deleted and recreated secret restarts numbering at version 1. If they differ, `read` emits `exec:<executionId>` so consumers redeploy on every run.

During `loadCredential`:

- **Versioned revision** – Requests the stored text with `version` pinned and verifies both `secret.id` and `secret.version`. A different ID throws `SecretReplacedError`. A different version fails too, which catches imported secrets where Infisical ignores the `version` query parameter and returns the current version.
- **Tracked revision** – Fetches the expanded value and verifies that `trackRevision()` reproduces the stored hash.
- **Execution revision** – Fetches the current expanded value without pinning a historical snapshot. A redelivered operation can observe a newer referenced value, so use tracking when consumers must detect reference changes deterministically.

`recordSecretValue()` registers both stored and expanded values with the process-wide scrubber before comparison or error formatting.

## Create-only stateless writer

`notation.infisical_secret` sets `writer: true` with an `initialValue` (`SecretInput.Initial`, `.Random`, or `.Deferred`). In Blood, stateless apps invoke `FrontEnd.deploy_stateless()`, which pipes `provider_graph(wanted)` into `notation graph --blood-stateless`.

The writer in `packages/infisical/src/stateless/secrets.ts` guards against duplicates per collection using a normalized `[projectId, environment, path, key]` key. Before evaluating `initialValue`, it calls `findSecret()` with `expandSecretReferences: false` so an existing or imported secret is never shadowed. When absent, `createSecret()` posts to `/api/v4/secrets/<key>` with `type: "shared"`:

- If Infisical returns an `approval` payload, the write stops before provisioning consumers because the secret is not yet live.
- Otherwise, `createSecret()` reads the secret back with `expandSecretReferences: true` and verifies both `id` and expanded `secretValue`.

See [Secrets Engine](./secrets-engine.md) for how credential revisions feed downstream consumer diffs.
