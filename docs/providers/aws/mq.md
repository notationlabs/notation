# Amazon MQ

Amazon MQ runs message brokers. Notation manages ActiveMQ and RabbitMQ brokers, configurations for them, and the users of an ActiveMQ broker. Amazon MQ has no calls to manage the users of a RabbitMQ broker.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                               | Manages                              | Status       |
| :---------------------------------- | :----------------------------------- | :----------- |
| [`MQBroker`](#broker)               | An ActiveMQ or RabbitMQ broker       | **Untested** |
| [`MQUser`](#user)                   | A user of an ActiveMQ broker         | **Untested** |
| [`MQConfiguration`](#configuration) | A set of engine settings for brokers | **Untested** |

Amazon MQ is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-mq")
```

Import the classes from the path of the service, `@notation/aws/resources/mq`.

## Broker

Keep the password of the first user in a [credential source](../../core/secrets.md), so that it never reaches the state:

```ts [infra/broker.ts]
import { MQBroker } from "@notation/aws/resources/mq";
import { sources } from "@notation/std/resources";

const password = new sources.Env("mq:admin-password", {
  config: { key: "MQ_ADMIN_PASSWORD", track: "hmac" },
});

export const broker = new MQBroker("mq:broker", {
  config: {
    BrokerName: "shop-orders",
    EngineType: "ACTIVEMQ",
    EngineVersion: "5.18",
    DeploymentMode: "SINGLE_INSTANCE",
    HostInstanceType: "mq.m5.large",
    PubliclyAccessible: false,
    SubnetIds: ["subnet-0123456789abcdef0"],
    SecurityGroups: ["sg-0123456789abcdef0"],
    InitialUser: { Username: "admin" },
    InitialUserPassword: password.credentials.value,
  },
});
```

Deploy waits until the broker runs, which can take 20 minutes. The broker costs money from then on, also while it is idle. The outputs are `BrokerId`, `BrokerArn` and `BrokerInstances`, which has the addresses that clients connect to.

**Deleting the broker deletes its messages, queues and users.** Deploy and destroy ask you to approve this loss first.

### Changes that wait for a restart

Amazon MQ applies a new `HostInstanceType`, `EngineVersion`, `Configuration` or directory only when the broker restarts. **Deploy never restarts the broker.** Restart it yourself, or wait for the `MaintenanceWindowStartTime`. Until then, deploy counts the change as made and doesn't send it again.

Amazon MQ can also install a newer version of the engine in that window. Deploy ignores a version that is newer than `EngineVersion`, and refuses to go back to an older one.

### Parameters

| Parameter                                                         | Description                                                                                                                                                      |
| :---------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BrokerName`                                                      | Required. Up to 50 letters, digits, `-` and `_`. Can't change                                                                                                    |
| `EngineType`, `DeploymentMode`, `PubliclyAccessible`              | Required. Can't change                                                                                                                                           |
| `HostInstanceType`                                                | Required. For example `"mq.m5.large"`                                                                                                                            |
| `SubnetIds`, `SecurityGroups`, `StorageType`, `EncryptionOptions` | Can't change. Deploy doesn't compare them with the broker                                                                                                        |
| `EngineVersion`                                                   | At least this version                                                                                                                                            |
| `AutoMinorVersionUpgrade`                                         | Whether Amazon MQ installs minor versions. Default `true`                                                                                                        |
| `Configuration`                                                   | The `Id` and `Revision` of a [configuration](#configuration)                                                                                                     |
| `StorageSize`                                                     | In GB, for some RabbitMQ clusters. Without it, the broker has the default size. Deploy doesn't notice if someone goes back to the default size outside your code |
| `InitialUser`, `InitialUserPassword`                              | The user that the broker starts with. Set both or neither                                                                                                        |
| `AuthenticationStrategy`                                          | `"SIMPLE"` (default), `"LDAP"` or `"CONFIG_MANAGED"`                                                                                                             |
| `LdapServerMetadata`, `LdapServiceAccountPassword`                | The directory that knows the users of an ActiveMQ broker. Set both or neither                                                                                    |
| `Logs`                                                            | Whether to send the `General` and `Audit` logs to CloudWatch Logs                                                                                                |
| `MaintenanceWindowStartTime`                                      | When Amazon MQ can restart the broker                                                                                                                            |
| `Tags`                                                            | An object. Deploy removes a tag that isn't in your code                                                                                                          |

The documentation of AWS disagrees about changing `SecurityGroups`, so deploy refuses it. Change the rules of the groups instead. Deploy also refuses to remove a setting after you set it, except `StorageSize`, `AutoMinorVersionUpgrade`, `AuthenticationStrategy` and `Tags`, because AWS doesn't say how.

### Passwords

Both passwords take only credentials, and deploy refuses plain text.

- **Deploy can change the password of the initial user only for ActiveMQ**, and the new one works after the next restart. For RabbitMQ, change the password in RabbitMQ, and keep the first value in the credential source. Set `track` or `version` on the source, because deploy would otherwise take each value for a new one, and refuse it.
- **A change of `LdapServerMetadata` needs the password too.** Deploy has the value only when the credential changes, so set a new `version` on its source in the same deploy. Deploy keeps optional settings of the directory that someone adds outside your code, such as `RoleName`.
- Deploy can't add, rename or remove the initial user. It doesn't notice if someone changes the user in the broker. When it changes the password, it keeps the `ConsoleAccess` and `Groups` that your code leaves out.

### What is left out

Notation doesn't manage data replication to another region, the sharing of a broker through AWS RAM, or restarts.

If a deploy stops during the create, the next one can find a broker with the name, and then refuses to take it over. Check the broker in Amazon MQ, and delete it only if it is yours. If Amazon MQ reports that it couldn't create the broker, correct the cause and delete the broker there, so that the next deploy creates it again.

## User

Keep the password in a [credential source](../../core/secrets.md), so that it never reaches the state:

```ts [infra/messaging.ts]
import { MQUser } from "@notation/aws/resources/mq";
import { sources } from "@notation/std/resources";
import { broker } from "./broker";

const ordersPassword = new sources.Env("orders-password", {
  config: { key: "MQ_PASSWORD", track: "hmac" },
});

export const orders = new MQUser("mq:orders", {
  config: {
    BrokerId: broker.outputRef("BrokerId"),
    Username: "orders",
    Password: ordersPassword.credentials.value,
    Groups: ["services"],
  },
});
```

**A change works only after the broker restarts.** This is true for a new user, a change and a delete. Restart the broker yourself, or wait for its maintenance window. Deploy doesn't wait or restart it.

- Until the restart, each deploy can plan the same change again.
- After a destroy, the user stays until the restart. Deploy refuses to create a user with the same name before then.

`Password` has 12 to 250 characters without `,`, `:` and `=`, and at least 4 different ones. Deploy can't see whether it was changed outside your code.

Without `ConsoleAccess`, `Groups` and `ReplicationUser`, an update turns off access to the web console, removes the user from its groups, and turns off replication. Deploy refuses a change of `BrokerId` and `Username`, and refuses a user that already exists.

## Configuration

```ts [infra/messaging.ts]
import { MQConfiguration } from "@notation/aws/resources/mq";

export const settings = new MQConfiguration("mq:settings", {
  config: {
    Name: "shop-orders",
    EngineType: "ACTIVEMQ",
    EngineVersion: "5.18",
  },
});
```

**A new configuration has the default settings of the engine.** Notation doesn't manage the settings themselves. Add a revision with your settings in Amazon MQ, then set the output `Id` and the number of the revision as the `Configuration` of your [broker](#broker).

Only `Tags` can change. Destroy deletes the configuration with all its revisions. AWS refuses this while a broker uses it.

If a deploy stops during the create, look for the configuration in Amazon MQ before you deploy again, and delete it if it is yours.

## Permissions

| Resource      | Permissions of `mq`                                                                                                                                                                                                                                            |
| :------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Broker        | `CreateBroker`, `DescribeBroker`, `ListBrokers`, `UpdateBroker`, `DeleteBroker`, and `CreateTags` and `DeleteTags` for tags. `DescribeUser` and `UpdateUser` for the initial user. Some changes also need `UpdateBrokerAccessConfiguration` and `iam:PassRole` |
| User          | `CreateUser`, `DescribeUser`, `UpdateUser`, `DeleteUser`                                                                                                                                                                                                       |
| Configuration | `CreateConfiguration`, `DescribeConfiguration`, `DeleteConfiguration`, and `CreateTags` and `DeleteTags` for tags                                                                                                                                              |
