# Secrets

Notation wires external secrets and provider-minted credentials into deployed resources. It keeps the value of a credential out of state, plans, logs and errors, and only in the memory of the deploy that writes it.

You can pass a secret to a resource in two ways:

| | Plain value, such as `process.env.STRIPE_KEY` | Credential, such as `stripeKey.credentials.value` |
| :--- | :--- | :--- |
| Accepted by | Any parameter. Notation protects it only in a sensitive one, such as an environment variable of a Lambda function | Only sensitive parameters that can change |
| In state | Usually a [salted hash](./state.md#secret-values) of the value, and in some cases plain text | The version of the credential |
| Updated when | The value changes | The version changes |

**Use a credential for a password or a token.** Someone who reads the state can guess a short value and check the guess against its hash, and [some values are still stored as plain text](./state.md#secret-values). The rest of this page is about credentials.

## External sources

External credential sources read secrets from your environment or vault without managing their upstream lifecycle. Removing a credential source from TypeScript deletes only its state record, never the secret at the source.

Install `@notation/std` to use the built-in `sources.Env` and `sources.Dotenv` sources:

```sh [Terminal]
@pm.add("@notation/std")
```

Declare a source in `infra/` and wire `.credentials.value` directly into a consumer such as `$lambda`:

::code-group

```ts [runtime/checkout.ts]
import { $lambda, type LambdaHandler } from "@notation/aws/lambda";
import { stripeKey } from "../infra/secrets";

export const checkout = $lambda({
  id: "checkout",
  env: () => ({
    STRIPE_KEY: stripeKey.credentials.value,
  }),
});

export const handler: LambdaHandler<typeof checkout> = async () => {
  const { STRIPE_KEY } = checkout.env();
  return { statusCode: 200, body: STRIPE_KEY ? "configured" : "missing" };
};
```

```ts [infra/secrets.ts]
import { sources } from "@notation/std/resources";

export const stripeKey = new sources.Env("stripe-key", {
  config: { key: "STRIPE_KEY" },
});
```

::

Set the variable in the shell that runs `plan` or `deploy`:

```sh [Terminal]
export STRIPE_KEY="sk_test_..."
```

Always reference credentials via `.credentials.<name>` and pass the reference whole. Calling `outputRef()` on a credential or passing a credential into `text`, `.map()`, or `all()` throws so plaintext never enters state.

### Change tracking

State has only the version of a credential, so `sources.Env` and `sources.Dotenv` decide whether downstream consumers need to update from `track` (or `version` on `sources.Env`):

| Option | Behaviour |
| :--- | :--- |
| `undefined` | Re-deploys consumers on every run |
| `track: "hmac"` | Compares a keyed HMAC-SHA256 hash using `NOTATION_TRACK_KEY` |
| `track: "scrypt"` | Compares a slow salted hash with no extra key |
| `version: "<id>"` | Uses the declared string as `revision` without reading the variable |

Use `"scrypt"` only for high-entropy generated secrets. The `version` option is available on `sources.Env`.

To update consumers only when the secret changes, set `track: "hmac"` on the source:

```ts [infra/secrets.ts]
export const stripeKey = new sources.Env("stripe-key", {
  config: { key: "STRIPE_KEY", track: "hmac" }, // [!code highlight]
});
```

`"hmac"` needs a key of its own, and `plan` and `deploy` fail without it. Make the key once:

```sh [Terminal]
openssl rand -hex 32
```

Keep the key with your other secrets, and set the same key on every machine and CI runner:

```sh [Terminal]
export NOTATION_TRACK_KEY="<the key>"
```

When you rotate secrets by bumping an explicit revision – or in stateless deployments where you do not want every deploy to read the environment variable – pass `version` to `sources.Env`:

```ts [infra/secrets.ts]
import { sources } from "@notation/std/resources";

export const jobToken = new sources.Env("job-token", {
  config: {
    key: "JOB_TOKEN",
    version: "release-3",
  },
});
```

`version` must be a non-empty, non-whitespace string and cannot be combined with `track`.

### Credentials for replacements

A version tells Notation whether a binding has changed. It cannot supply the secret for a new instance. **Make the value available to both plan and deploy**, even when the version stays the same.

For a definite replacement, Notation checks the sources for the resource and any dependents it must recreate. Deploy checks before changing cloud resources. If the check fails, restore access to the source named in the error and retry. For example, set the missing environment variable on the machine running the command. Changing the version won't restore the value.

If a source depends on a resource that this deploy creates or replaces, Notation waits for its outputs. That check can fail after changes have started. If drift or a newly resolved output forces a replacement during deploy, Notation checks the affected dependents before deleting them.

### Stateless deployments

Import `sources.Env` or `sources.Dotenv` from `@notation/std/stateless` for stateless resources or a [state token](./state.md#remote-state-state-token) in project config. For example, to read an environment variable in a stateless deployment:

```ts [infra/secrets.ts]
import { sources } from "@notation/std/stateless";

export const stateToken = new sources.Env("state-token", {
  config: {
    key: "STATE_TOKEN",
    version: "r1",
  },
});
```

Each stateless credential source loads its secret value at most once per deployment across all consumers, scrubs loaded strings from errors, and can only be wired into `sensitive` fields.

### Writable credentials

Use `sources.Dotenv` to read a file. Use `secrets.Dotenv` in a stateless deployment to create a missing key or keep it in sync with another credential. For example, generate a webhook key only if it doesn't exist:

```ts [infra/secrets.ts]
import { randomKey } from "@notation/std/generators";
import { secrets } from "@notation/std/stateless";

export const webhook = new secrets.Dotenv("webhook", {
  config: {
    path: ".env.local",
    key: "WEBHOOK_KEY",
    initialValue: randomKey({ bytes: 32 }),
  },
});
```

`randomKey` returns a generator, not the key. It accepts a whole number of bytes (at least 16) and generates a hex string. Pass `webhook.credentials.value` to a sensitive field. Reading the credential alone never writes the file.

| Config | On deploy |
| :--- | :--- |
| `initialValue` | Call a generator or copy a credential reference only if the key is absent. Keep an existing value and reject an empty one. |
| `value` | Copy a credential reference on each deploy, writing only if the value differs. |
| Neither | A service such as [managed state](./state.md#remote-state-state-token) must supply an initialiser before deployment. For read-only access, use `sources.Dotenv`. |

To follow changes to an environment variable, use `value` instead of `initialValue`:

```ts [infra/secrets.ts]
import { secrets, sources } from "@notation/std/stateless";

const input = new sources.Env("input", { config: { key: "WEBHOOK_KEY" } });
export const webhook = new secrets.Dotenv("webhook", {
  config: {
    path: ".env.local",
    key: "WEBHOOK_KEY",
    value: input.credentials.value,
  },
});
```

Keep the destination file untracked and ignored by Git. Paths resolve from the project root. Use a regular file without links and a non-empty, single-line value. Declare at most one writer per file and key. Notation doesn't export the value to the process environment.

## Secret providers

Choose where to store the state token independently of where you host the state store. Each provider can save the token on first deploy or read an existing token:

- [1Password: use a vault item](../providers/1password/sources.md#state-tokens)
- [Infisical: use a shared secret](../providers/infisical/sources.md#state-tokens)

## Minted credentials

Resources that generate credentials on creation – such as `AccountToken` in [Cloudflare Secrets](../providers/cloudflare/secrets.md) – expose them through `.credentials.<name>` just like external sources:

```ts [infra/tokens.ts]
import * as cloudflare from "@notation/cloudflare/resources";

export const store = new cloudflare.secretsStore.SecretsStore("account-store");

export const deployToken = new cloudflare.tokens.AccountToken("deploy-token", {
  config: {
    Policies: [
      {
        effect: "allow",
        permissionGroups: ["Workers Scripts Write"],
        resources: { [`com.cloudflare.api.account.${process.env.CLOUDFLARE_ACCOUNT_ID!}`]: "*" },
      },
    ],
  },
});

export const deployTokenSecret =
  new cloudflare.secretsStore.SecretsStoreSecret("deploy-token-secret", {
    config: { Value: deployToken.credentials.Value },
    dependencies: { store },
  });
```

Notation holds the minted token in memory while creating or updating consumers and writes only an opaque version marker to state. On a later deploy, in a new process, if a consumer needs the credential again:

- **Credential sources** – Reload the secret automatically under the same version.
- **Rotatable resources** – Issue a fresh value via rotation (such as `AccountToken`) and update affected consumers. For a token, [replacing it](../providers/cloudflare/secrets.md#replace-a-token-instead-of-renewing-it) is safer.
- **Non-rotatable resources** – Fail pre-flight validation with `UnobtainableCredentialError`, printing ready-to-run `--credential` and `--replace` commands (see [Recovery](./recovery.md)).

## Redaction

Notation prevents accidental secret leaks in logs and exceptions using `Redacted<T>` (`@notation/core`) and automatic error scrubbing.

Wrap sensitive runtime values in `Redacted` so logging prints `Redacted(<hidden>)` and accidental string or JSON coercion throws `RedactedValueError`:

```ts [infra/redacted.ts]
import { Redacted } from "@notation/core";

const stripeKey = new Redacted("sk_live_orders_123");

// Explicit unwrap at the boundary where the secret is sent:
const headers = { Authorization: `Bearer ${stripeKey.unwrap()}` };

console.log(stripeKey); // Redacted(<hidden>)
```

Any secret loaded or minted during a run is also scrubbed to `<hidden>` across thrown errors and validation messages.
