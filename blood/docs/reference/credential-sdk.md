# Credential SDK

Source functions need `notation.Infra`. They declare a source with the supplied `id` and return a `notation.Credential` for its `value` field. The handle can be given to consumers before the value exists.

## Read a value

| Function | Required options besides `id` | Optional settings |
| --- | --- | --- |
| `notation.env` | `key` | `version` or `track` |
| `notation.dotenv` | `path`, `key` | `track` |
| `notation.one_password` | `reference` | `track` |
| `notation.infisical` | `project_id`, `environment`, `key` | `path` defaults to `"/"`, also accepts `track` |

`version` is an `Option<str>` you control. Version changes must accompany changes to the value. The alternative `track` is an `Option<notation.Track>`. Choose `.Hmac` with a stable private `NOTATION_TRACK_KEY` or `.Scrypt` for high-entropy values. See [Secrets](../core/secrets.md) for the defaults, [1Password](../providers/1password/sources.md) and [Infisical](../providers/infisical/sources.md) for provider-specific revision rules.

## Bind a credential

```blood [infra/shop.blood]
let key = notation.env(
    id: "payments", key: "PAYMENT_KEY", version: .Some("v3"),
)
checkout.add_env([("PAYMENT_KEY", .Secret(key))])
```

The example assumes a declared Lambda handle named `checkout`. A Worker takes `.Secret(key)` in `bindings`. A Secrets Store secret takes the handle directly. Infrastructure code cannot read the plaintext from the handle.

A provider that issues its own credentials can return a handle through `resource.credential(field)`. At a lower level, `notation.credential(id, field)` creates the same reference. Keep credential names distinct from ordinary output names.

## Write a value

The following writers are for [stateless apps](./project-config.md#stateless-apps). Each accepts an input as the first argument.

| Writer | Destination |
| --- | --- |
| `notation.dotenv_secret` | `id`, `path` and `key` |
| `notation.api_credential` | `id`, `vault` and `title` of a 1Password API Credential |
| `notation.infisical_secret` | `id`, `project_id`, `environment`, `key` and optional `path` |

### notation.SecretInput

| Variant | Effect |
| --- | --- |
| `.Value(ref)` | Copy on each deployment. Only a dotenv writer accepts this form. |
| `.Initial(ref)` | Supply a credential for a missing destination. |
| `.Random(bytes)` | Generate a value for a missing destination. Give a positive byte count. |
| `.Deferred` | Receive a value during [Worker installation](../providers/cloudflare/secrets.md#initialize-a-stateless-worker). |

A [managed state store](./project-config.md#token-sources) needs a token before the graph is available. Give its configuration a `notation.StateToken`. Application credential handles cannot open the store that tracks them.
