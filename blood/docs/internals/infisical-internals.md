# Infisical source

`notation.infisical` records the type `infisical/secrets/InfisicalSecret` and a project, environment, folder and key. Both engines use `packages/infisical/src/resources/infisical-secret.ts` for revision checks. This keeps an engine switch from looking like a secret change.

## Choose a revision

The provider needs to detect changes to the value a consumer will actually receive. A secret containing a reference can change when only the referenced value changes.

| Case | Revision |
| --- | --- |
| Tracking requested | A tracked revision of the expanded value |
| Stored and expanded text match | The secret ID and version |
| Expansion changes the text | The current execution ID |

Without tracking, the provider requests both forms to make this distinction. A new secret under an old key can restart at version one, so version alone would be insufficient.

## Load for a write

A versioned load requests the selected version and checks the returned ID and version. An imported secret may give the current version instead. A mismatch stops the write. For a tracked revision the provider expands the value again and verifies the revision.

An execution-based revision does not pin a historical value. A redelivered operation can see a different expansion. Use [tracking](../providers/infisical/sources.md) when a deployment must distinguish such changes.

## Authentication

The TypeScript client first considers a supplied access token, then universal authentication, then a machine identity with an OIDC token. It caches login results in the client process. The Blood graph needs only the source configuration. Authentication material belongs to the client.
