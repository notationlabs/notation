# Secrets

Manage Cloudflare Secrets Store entries and account API tokens in TypeScript, wiring credentials into [Workers](./workers.md) and [Containers](./containers.md) without storing plaintext in state, plans, or bundles.

Grant `CLOUDFLARE_API_TOKEN` **Secrets Store: Edit** for `SecretsStore` and `SecretsStoreSecret`, and **Account API Tokens: Edit** for `AccountToken` (see [Cloudflare Overview](./overview.md)).

## Choosing a secret type

Cloudflare provides three ways to supply credentials, all keeping plaintext out of state, plans, and bundles (see [Secrets](../../core/secrets.md)):

- **Worker secrets (`secret_text`)** – Pass a credential directly in Worker `bindings()` (such as `source.credentials.value`). Typed as `string` in `env` for synchronous reads via `env.NAME`; best for single-Worker credentials.
- **Secrets Store (`secrets_store_secret`)** – Store a credential in `SecretsStore` using `SecretsStoreSecret` and bind the resource to one or more Workers. Typed as `SecretsStoreSecret` in `env` for asynchronous reads via `await env.NAME.get()`; best for shared or independently rotated secrets.
- **Account tokens (`AccountToken`)** – Provision scoped Cloudflare API tokens with permission policies, IP filters, and expiry timestamps, then pass `token.credentials.Value` into a Worker secret or a `SecretsStoreSecret`.

Declare a direct Worker secret, a shared `SecretsStoreSecret`, and an `AccountToken`, then read all three inside one Worker:

::code-group

```ts [runtime/api.ts]
import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { deployToken, stripeKey, webhookSecret } from "../infra/secrets";

export const api = $worker({
  id: "api",
  compatibilityDate: "2026-10-12",
  bindings: () => ({
    STRIPE_KEY: stripeKey.credentials.value,
    WEBHOOK_SECRET: webhookSecret,
    DEPLOY_TOKEN: deployToken.credentials.Value,
  }),
});

export default {
  async fetch(_request, env) {
    const sharedSecret = await env.WEBHOOK_SECRET.get();
    return Response.json({
      hasStripeKey: Boolean(env.STRIPE_KEY),
      hasSharedSecret: Boolean(sharedSecret),
      hasDeployToken: Boolean(env.DEPLOY_TOKEN),
    });
  },
} satisfies WorkerHandler<typeof api>;
```

```ts [infra/secrets.ts]
import { secretsStore, tokens } from "@notation/cloudflare/resources";
import { sources } from "@notation/std/resources";

export const store = new secretsStore.SecretsStore("account-store");

export const stripeKey = new sources.Env("stripe-key", {
  config: { key: "STRIPE_KEY" },
});

const webhookSource = new sources.Env("webhook-source", {
  config: { key: "WEBHOOK_SECRET" },
});

export const webhookSecret = new secretsStore.SecretsStoreSecret(
  "webhook-secret",
  {
    config: { Value: webhookSource.credentials.value },
    dependencies: { store },
  },
);

export const deployToken = new tokens.AccountToken("deploy-token", {
  config: {
    Policies: [
      {
        effect: "allow",
        permissionGroups: ["Workers Scripts Write"],
        resources: {
          [`com.cloudflare.api.account.${process.env.CLOUDFLARE_ACCOUNT_ID!}`]:
            "*",
        },
      },
    ],
  },
});
```

::

## Secrets Store

Cloudflare permits **one Secrets Store per account**, shared across every application and stage in that account. Instantiate `secretsStore.SecretsStore` with no configuration – Notation derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, adopts your existing store or creates one, and leaves the shared store intact when [`notation destroy`](../../cli/destroy.md) removes a stage's `SecretsStoreSecret` entries.

### Secret updates

`SecretsStoreSecret` records only a version marker in state and updates Cloudflare only when the source credential's version changes. Manual edits to a secret's value in the Cloudflare dashboard are not detected as drift because Cloudflare never returns secret values on read, while externally deleted secrets appear missing in `notation plan` and recreate on deploy.

Deploy doesn't notice when a secret's scopes change outside Notation either. A Worker needs the `workers` scope to bind the secret and to read it, so if you remove that scope, `await env.NAME.get()` starts to throw in the deployed Workers that bind the secret. Add the scope back in Cloudflare, and the same deployments read the value again.

### Container registries

`containers.ContainerRegistry` binds a `SecretsStore` using `store.outputRef("StoreId")` in `Auth.private_credential.store_id`:

```ts [infra/registry.ts]
import { containers, secretsStore } from "@notation/cloudflare/resources";

const store = new secretsStore.SecretsStore("account-store");

export const ecrRegistry = new containers.ContainerRegistry("ecr-registry", {
  config: {
    Domain: "123456789012.dkr.ecr.us-east-1.amazonaws.com",
    Kind: "ECR",
    Auth: {
      public_credential: process.env.ECR_PULL_ACCESS_KEY_ID!,
      private_credential: {
        store_id: store.outputRef("StoreId"),
        secret_name: "orders-ecr-pull-secret",
      },
    },
  },
});
```

`SecretsStoreSecret` creates `"workers"`-scoped secrets, whereas container registries require `"containers"` scope. Provision registry pull secrets externally with `"containers"` scope and pass `secret_name` alongside `store.outputRef("StoreId")` (see [Containers](./containers.md)).

## Account tokens

`tokens.AccountToken` provisions an account-owned Cloudflare API token with permission policies, optional CIDR IP filters, and optional validity timestamps.

Configure `Policies`, `Condition`, `ExpiresOn`, and `NotBefore`, then pass `token.credentials.Value` to a `SecretsStoreSecret` or Worker binding:

```ts [infra/tokens.ts]
import { secretsStore, tokens } from "@notation/cloudflare/resources";

export const store = new secretsStore.SecretsStore("account-store");

export const ordersDeployToken = new tokens.AccountToken(
  "orders-deploy-token",
  {
    config: {
      Policies: [
        {
          effect: "allow",
          permissionGroups: ["Workers Scripts Write"],
          resources: {
            [`com.cloudflare.api.account.${process.env.CLOUDFLARE_ACCOUNT_ID!}`]:
              "*",
          },
        },
      ],
      Condition: {
        requestIp: {
          in: ["198.51.100.0/24"],
          notIn: ["198.51.100.99/32"],
        },
      },
      ExpiresOn: "2028-01-01T00:00:00Z",
      NotBefore: "2026-01-01T00:00:00Z",
    },
  },
);

export const ordersDeployTokenSecret = new secretsStore.SecretsStoreSecret(
  "orders-deploy-token-secret",
  {
    config: { Value: ordersDeployToken.credentials.Value },
    dependencies: { store },
  },
);
```

Keep these operational behaviours in mind when using `AccountToken`:

- **In-place updates** – Changing `Name`, `Policies`, `Condition`, `ExpiresOn`, or `NotBefore` updates the existing token in place while preserving its `TokenId` and `Value`; removing `Condition`, `ExpiresOn`, or `NotBefore` from your code clears those fields.
- **Fixed timestamps** – Always pass fixed ISO 8601 UTC timestamps rather than `new Date(...)`, which would update the token on every deploy.
- **Expiry in the past** – A create with an `ExpiresOn` that has passed fails before deploy calls Cloudflare, which would otherwise create the token already expired. An update to such a time fails with Cloudflare's error.
- **Empty resource maps** – A policy that maps a resource to `{}` fails before deploy creates or updates the token. Cloudflare would refuse the update but still apply its other changes, such as a new `Name` or `Condition`.
- **Automatic rotation** – Cloudflare returns `Value` only on creation and rotation. When a new deploy process needs the value (for new consumers, recreated secrets, or a re-run after a crash), Notation rolls the token, invalidating the old value and updating every consumer. [Replacing the token](#replace-a-token-instead-of-renewing-it) is safer.
- **Unknown create outcome** – When Cloudflare doesn't answer a token create, such as after a network failure or a 5xx error, the deploy fails and names the token. The same can happen without this error if the deploy is stopped while the create runs. The next deploy creates the token again. Notation never deletes a token it can't prove it created, and Cloudflare allows two tokens with the same name, so a token that the failed create made stays in the account with a lost value. Delete it in the dashboard: it has the token's name and isn't the `TokenId` that the deployment tracks.
- **Manual replacement** – `notation deploy --credential` rejects `AccountToken` because `AccountToken` rotates automatically.

### Replace a token instead of renewing it

When `notation plan` shows `new value for Value` for a token, deploy will renew it. The old value then stops working at once, before deploy has given the new one to every resource. If a resource fails to update or delete, it has no access until a later deploy succeeds.

Until deploy does this by itself, it is safer to replace the token in that deploy:

```sh [Terminal]
@pm.run("notation", "plan --replace orders-deploy-token")
@pm.run("notation", "deploy --replace orders-deploy-token@<instanceHash>")
```

Deploy creates a new token, gives its value to the resources that use it, and deletes the old token at the end. The old value works until then. If the deploy fails before the end, the old token stays, and a later deploy deletes it.

Check these before you replace a token:

- **The `TokenId` and the generated `Name` change.** R2's S3 access keys use the token's ID, so update them if you copied them somewhere else. Copies of the value outside the deployment stop working when deploy deletes the old token.
- **A new token can take up to a minute to work.**
- **Settings made in the dashboard aren't copied.** The new token has only the limits that are in your code.
- **Don't replace the token of a [Pipelines sink](./pipelines.md#change-or-delete-a-sink) that a pipeline uses.** The pipeline keeps the old token, which the replacement deletes. A renewal has the same problem, because the old value stops working.

## Reference

### Credential references

Notation separates secret references from plain outputs so secret values never enter state or derived expressions (see [Types](../../core/types.md)):

- **`CredentialRef<string>` (`kind: "credential"`)** – Returned by `producer.credentials.<key>` and passed whole into secret-accepting fields; `outputRef()`, `text`, `.map()`, and `all()` reject it.
- **`OutputRef<string>` (`kind: "output"`)** – Returned by `resource.outputRef(key)` for non-secret outputs such as `StoreId` or `TokenId`, compatible with `text`, `.map()`, and `all()`.

### `SecretsStore`

`secretsStore.SecretsStore` (`cloudflare/secrets-store/SecretsStore`) from `@notation/cloudflare/resources` takes no `config` fields:

| Property    | Description                                             |
| :---------- | :------------------------------------------------------ |
| `AccountId` | Derived immutable `string` from `CLOUDFLARE_ACCOUNT_ID` |
| `StoreId`   | Computed `string` adopted or created store ID           |

Reference `StoreId` via `.outputRef("StoreId")`. Creation adopts an existing account store or creates `default_secrets_store`, and deletion is a no-op so shared stages stay unaffected.

### `SecretsStoreSecret`

`secretsStore.SecretsStoreSecret` (`cloudflare/secrets-store/SecretsStoreSecret`) from `@notation/cloudflare/resources` requires `dependencies: { store }`:

| Property    | Description                                               |
| :---------- | :-------------------------------------------------------- |
| `Value`     | Required sensitive `CredentialRef<string>` secret value   |
| `Name`      | Generated physical name `<app>--<stage>--<id>-<instance>` |
| `SecretId`  | Computed `string` store secret ID assigned by Cloudflare  |
| `StoreId`   | Derived `string` store ID from `dependencies.store`       |
| `AccountId` | Derived `string` account ID from `dependencies.store`     |

`Value` accepts a credential reference from `@notation/std/resources`, [Infisical](../infisical/sources.md), or `AccountToken`, and must be 1 to 65,536 bytes in UTF-8. `Name` is capped at 255 characters (see [Physical Names](../../core/physical-names.md)) and may hold only ASCII letters, digits, `-`, `_`, `[`, `\`, `]`, `^` and `` ` ``, so an app or stage name with other characters fails validation before deploy calls Cloudflare.

Secrets are created with `scopes: ["workers"]`. Cloudflare marks each write `pending` until it takes effect, and deploy waits for the secret to become `active` before it deploys the Workers that bind it. Deletion matches by physical `Name` and succeeds quietly if the secret or store is already gone.

### `AccountToken`

`tokens.AccountToken` (`cloudflare/tokens/AccountToken`) from `@notation/cloudflare/resources` manages account-owned API tokens:

| Property            | Description                                                                                      |
| :------------------ | :----------------------------------------------------------------------------------------------- |
| `Name`              | Generated physical name `<app>--<stage>--<id>-<instance>`; a new name renames the token in place |
| `AccountId`         | Derived immutable `string` from `CLOUDFLARE_ACCOUNT_ID`                                          |
| `TokenId`           | Computed `OutputRef<string>` Cloudflare token ID                                                 |
| `credentials.Value` | Sensitive `CredentialRef<string>` token secret passed to consumers                               |

`Name` is capped at 120 characters (see [Physical Names](../../core/physical-names.md)).

#### Policies

`Policies` is a non-empty array of policy objects:

| Property           | Description                                                 |
| :----------------- | :---------------------------------------------------------- |
| `effect`           | Policy effect, `"allow"` or `"deny"`                        |
| `permissionGroups` | Non-empty array of exact Cloudflare permission group names  |
| `resources`        | Map of Cloudflare resource scopes to `"*"` or nested scopes |

Use exact permission group names from the Cloudflare dashboard, such as `"Workers Scripts Write"` or `"Account Settings Read"`. Names match with case, so `"workers scripts write"` matches no group. Map scopes using `{ [`com.cloudflare.api.account.${accountId}`]: "*" }` for account scope or `{ [`com.cloudflare.api.account.${accountId}`]: { "com.cloudflare.api.account.zone.*": "*" } }` for zone scope.

Notation uses `resources` to disambiguate permission group names that exist at multiple scopes (such as `"Logs Write"`). Split ambiguous multi-scope entries into separate objects in `Policies`.

#### Conditions

`Condition` accepts `{ requestIp?: { in?: string[]; notIn?: string[] } }` containing CIDR strings, `OutputRef<string>`, or `Derived<string>`. Ranges are sorted and normalised so list order never triggers updates. An empty `in` or `notIn` list doesn't restrict the token, so Notation treats it as no condition.

#### Lifetimes

`ExpiresOn` and `NotBefore` accept ISO 8601 UTC timestamps (`YYYY-MM-DDTHH:MM:SSZ` or `.sssZ`), normalised to whole seconds. A create needs an `ExpiresOn` in the future.

#### Token drift

**Deploy refuses an update that would remove a limit that your code never had**, such as an expiry, an IP range or a policy with the effect `"deny"` that someone added in the dashboard. The error names the limit. Add it to your code, or remove it in the dashboard. A replacement creates a new token without that limit. An update still sends all the settings in your code, so it [can undo](../../core/reconciliation.md#changes-that-an-update-can-undo) a stricter limit that someone set, such as an earlier expiry. If you also changed the code of the resource, plan doesn't show this.

If your code hasn't changed, external dashboard edits to the name, `Policies`, `ExpiresOn`, `NotBefore` or `Condition.requestIp` appear as drift and reconcile on deploy. If someone added a policy that denies, or an IP range to a `Condition` that your code has, deploy fails until you add it to your code or remove it in the dashboard. An `ExpiresOn`, a `NotBefore` or a whole `Condition` that your code doesn't have, removed `ExpiresOn` or `NotBefore` values and disabled token statuses are not checked as drift; deleted tokens recreate and rotate across every consumer. Replacement creates the new token, updates all consumers, and deletes the old token at the end of deploy.
