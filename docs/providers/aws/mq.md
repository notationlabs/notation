# Amazon MQ

Amazon MQ runs message brokers. This resource manages the users of an ActiveMQ broker. Amazon MQ has no calls to manage the users of a RabbitMQ broker.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class             | Manages                      | Status       |
| :---------------- | :--------------------------- | :----------- |
| [`MQUser`](#user) | A user of an ActiveMQ broker | **Untested** |

Amazon MQ is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-mq")
```

Import the class from the path of the service, `@notation/aws/resources/mq`.

Notation doesn't manage brokers. Create them outside Notation.

## User

Keep the password in a [credential source](../../core/secrets.md), so that it never reaches the state:

```ts [infra/messaging.ts]
import { MQUser } from "@notation/aws/resources/mq";
import { sources } from "@notation/std/resources";

const password = new sources.Env("orders-password", {
  config: { key: "MQ_PASSWORD", track: "hmac" },
});

export const orders = new MQUser("mq:orders", {
  config: {
    BrokerId: "b-11111111-2222-3333-4444-555555555555",
    Username: "orders",
    Password: password.credentials.value,
    Groups: ["services"],
  },
});
```

**A change works only after the broker restarts.** This is true for a new user, a change and a delete. Restart the broker yourself, or wait for its maintenance window. Deploy doesn't wait or restart it.

- Until the restart, each deploy can plan the same change again.
- After a destroy, the user stays until the restart. Deploy refuses to create a user with the same name before then.

`Password` has 12 to 250 characters without `,`, `:` and `=`, and at least 4 different ones. Deploy can't see whether it was changed outside your code.

Without `ConsoleAccess`, `Groups` and `ReplicationUser`, an update turns off access to the web console, removes the user from its groups, and turns off replication. Deploy refuses a change of `BrokerId` and `Username`, and refuses a user that already exists.

## Permissions

Deploy needs `CreateUser`, `DescribeUser`, `UpdateUser` and `DeleteUser` of `mq`.
