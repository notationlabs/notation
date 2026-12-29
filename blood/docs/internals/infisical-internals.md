# Infisical source

The Blood CLI runs `curl` from `blood/packages/cli/infisical.blood`. It reads shared secrets, including imports, through `/api/v4/secrets/{key}`. It preserves any site path prefix in `INFISICAL_DOMAIN` and removes a trailing `/api`. The default is `https://app.infisical.com`.

## Signing in

The CLI checks `INFISICAL_TOKEN` first. Otherwise it uses Universal Auth if either client variable is set. Set both `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID` and `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET`.

For OIDC set `INFISICAL_IDENTITY_ID` and provide `INFISICAL_JWT`. In GitHub Actions the CLI can request a token using `ACTIONS_ID_TOKEN_REQUEST_URL` and `ACTIONS_ID_TOKEN_REQUEST_TOKEN`. Set `INFISICAL_OIDC_AUDIENCE` to specify an audience.

Concurrent requests share a login for half its reported lifetime. If the server omits the lifetime, the CLI assumes 600 seconds. A failed login does not populate the cache. Bearer tokens travel in the curl process environment and JSON bodies on stdin. The CLI discards raw responses and stderr on errors.

## Reading a revision

With tracking, the CLI hashes the expanded value. On load it fetches the expanded value again and checks the digest.

Without tracking, the CLI compares the stored and expanded text. When they differ, the revision is `exec:<execution ID>` so a change in a referenced value can reach consumers on the next deploy. Otherwise the revision is `version:<secret ID>:<version>`. On load the CLI requests that version and checks both fields. This catches a replacement under the same key or an import that ignored the requested version.

## Creating a shared secret

Only a confirmed missing secret permits creation. A writer reuses existing and imported secrets. After a successful POST, the CLI checks the returned ID and expanded value against a fresh read. If Infisical requires approval, approve the creation before deploying again.

The TypeScript engine and TypeScript declarations use `@notation/infisical`. Blood uses its native Infisical client for shared state, including installation.
