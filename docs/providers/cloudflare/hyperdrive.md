# Hyperdrive

Cloudflare Hyperdrive lets Workers use a Postgres or MySQL database that runs somewhere else. It keeps connections to the database open and caches the answers of queries that only read. Notation manages the configurations, which say how to reach a database.

> **`HyperdriveConfig` is Untested.** Notation's tests have no database for it, so it only follows the facts that are known about Cloudflare's API. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) a configuration, even with `--override-loss-protection`. You can still change it in place or destroy it.

Deploying a configuration requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Hyperdrive Write** permission on the account (see [Cloudflare Overview](./overview.md)). To use `Mtls` certificates, the token also needs **SSL and Certificates Read**.

## Declare a configuration

Set the environment variable `ORDERS_DB_PASSWORD` to the password of the database user where you run deploy. Then declare the configuration with `hyperdrive.HyperdriveConfig` from `@notation/cloudflare/resources`:

```ts [infra/database.ts]
import { deployment } from "@notation/core";
import { hyperdrive } from "@notation/cloudflare/resources";
import { sources } from "@notation/std/resources";

const { app, stage } = deployment();

const password = new sources.Env("orders-db-password", {
  config: { key: "ORDERS_DB_PASSWORD" },
});

export const ordersDatabase = new hyperdrive.HyperdriveConfig("database:orders", {
  config: {
    ConfigName: `${app}--${stage}--orders`,
    Origin: {
      scheme: "postgres",
      host: "db.example.com",
      port: 5432,
      database: "orders",
      user: "app",
    },
    Password: password.credentials.value,
    Caching: { max_age: 30 },
  },
});
```

Cloudflare connects to the database before it accepts the configuration, so the database must be running and allow connections from Cloudflare's addresses.

**A `$worker` can't bind a configuration yet.** Use the output `ConfigId` in a Worker that you deploy in another way, such as with Wrangler.

`Origin` depends on where the database is:

| Database | Set in `Origin` |
| :--- | :--- |
| Has a public address | `host` and `port` |
| Behind a [tunnel](./tunnels.md) that Access protects | `host` and `access_client_id`. Also set the parameter `AccessClientSecret` |
| Reached by a Workers VPC service | `service_id` |

Each also needs `scheme`, `database` and `user`. Notation can't declare a PlanetScale integration.

## Change a configuration

Deploy changes a configuration in place, and its `ConfigId` stays the same. It sets back what someone changed outside Notation, except for the password and the client secret, which Cloudflare never returns. Cached answers stay in the cache after a change, even when the database is another one.

Deploy refuses these changes:

- **Another kind of `Origin`**, such as from a public address to a tunnel. Declare a second configuration instead.
- **Removing `OriginConnectionLimit`**, because Cloudflare keeps the last limit. Set another one.
- **Removing `mtls_certificate_id` from `Mtls`**, because it isn't known if Cloudflare allows it.
- **A new `CLOUDFLARE_ACCOUNT_ID`**. Set it back, or deploy to another stage.

## Delete a configuration

Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss of the ID first. Your database keeps its data, but the queries of every Worker that uses the configuration fail.

Deploy never takes over a configuration. If a deploy stops while it creates one, the next deploy can fail because the name is in use. Check that no Worker uses that configuration, delete it in the Cloudflare dashboard and deploy again.

## Reference

`hyperdrive.HyperdriveConfig` (`cloudflare/hyperdrive/HyperdriveConfig`), **Untested**, derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `ConfigName` | Required name, unique in the account. Lowercase letters, digits and hyphens |
| `Origin` | Required. The database, as [above](#declare-a-configuration). `scheme` is `"postgres"`, `"postgresql"` or `"mysql"` |
| `Password` | Required password of the database user |
| `AccessClientSecret` | The client secret of the Access service token in `Origin` |
| `Caching` | `disabled`, or `max_age` (at most 3600) and `stale_while_revalidate` in seconds. Cloudflare's defaults are 60 and 15 |
| `Mtls` | `ca_certificate_id`, `mtls_certificate_id` and `sslmode`. Not for a VPC service |
| `OriginConnectionLimit` | About how many connections Hyperdrive opens, from 5 to about 20 on the Free plan and 1500 on the Paid plan |

The output `ConfigId` is the configuration's ID.

For Postgres, `sslmode` is `"require"`, `"verify-ca"` or `"verify-full"`. For MySQL, it is `"REQUIRED"`, `"VERIFY_CA"` or `"VERIFY_IDENTITY"`. The modes that verify need a `ca_certificate_id`, and `"require"` can't have one.

Cloudflare allows 10 configurations in an account on the Free plan and 100 on the Paid plan.
