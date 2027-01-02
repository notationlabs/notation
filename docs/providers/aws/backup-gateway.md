# AWS Backup gateway

Backup gateway connects AWS Backup to VMware, so that it can back up your virtual machines. A gateway is an appliance that runs on your VMware host, and a hypervisor is the address and login of your vCenter server.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                    | Manages                            | Status       |
| :--------------------------------------- | :--------------------------------- | :----------- |
| [`BackupGatewayGateway`](#gateway)       | An activated gateway               | **Untested** |
| [`BackupGatewayHypervisor`](#hypervisor) | The connection to a vCenter server | **Untested** |

Backup gateway is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-backup-gateway")
```

Import the classes from the path of the service, `@notation/aws/resources/backup-gateway`.

Notation doesn't connect a gateway to a hypervisor. Do that in the AWS Backup console. Until then, the hypervisor can't be backed up.

## Gateway

First deploy the gateway appliance to VMware and turn it on. Then get its activation key from its local console, and pass the key in an environment variable:

```ts [infra/vmware.ts]
import { BackupGatewayGateway } from "@notation/aws/resources/backup-gateway";
import { sources } from "@notation/std/resources";

const activationKey = new sources.Env("vmware:activation-key", {
  // Without `track`, each deploy would try to replace the gateway.
  config: { key: "GATEWAY_ACTIVATION_KEY", track: "hmac" },
});

export const gateway = new BackupGatewayGateway("vmware:gateway", {
  config: {
    ActivationKey: activationKey.credentials.value,
    GatewayDisplayName: "office",
    GatewayType: "BACKUP_VM",
  },
});
```

Set `NOTATION_TRACK_KEY` too, which `track: "hmac"` needs. [Secrets](../../core/secrets.md) describes sources and `track`.

- An unused key expires after 30 minutes. **Keep the same key in the variable after the create**, although AWS no longer needs it. Deploy refuses another one.
- Only `GatewayDisplayName` and `Tags` can change. Notation doesn't manage the time of the maintenance, so set it in the console.
- **Destroying a gateway ends its activation.** AWS can't activate it again, so you then need a new appliance.

## Hypervisor

```ts [infra/vmware.ts]
import { BackupGatewayHypervisor } from "@notation/aws/resources/backup-gateway";

const password = new sources.Env("vmware:password", {
  config: { key: "VCENTER_PASSWORD", track: "hmac" },
});

const username = new sources.Env("vmware:username", {
  config: { key: "VCENTER_USERNAME", track: "hmac" },
});

export const vcenter = new BackupGatewayHypervisor("vmware:vcenter", {
  config: {
    Name: "office-vcenter",
    Host: "vcenter.example.com",
    Username: username.credentials.value,
    Password: password.credentials.value,
  },
});
```

State never holds the login. Deploy doesn't test the connection, and a wrong password doesn't make it fail.

Everything except `KmsKeyArn` can change. Deploy refuses to remove `Username` or `Password`. With a KMS key of your own, the default role of AWS Backup can't make backups, so use a role with `kms:Decrypt`. Notation doesn't manage the log group of a hypervisor.

Destroy deletes only the connection, and leaves the vCenter server as it is.

## Permissions

| Resource   | Permissions of `backup-gateway`                                                          |
| :--------- | :--------------------------------------------------------------------------------------- |
| Gateway    | `CreateGateway`, `GetGateway`, `UpdateGatewayInformation`, `DeleteGateway`               |
| Hypervisor | `ImportHypervisorConfiguration`, `GetHypervisor`, `UpdateHypervisor`, `DeleteHypervisor` |
| Both       | `ListTagsForResource`, `TagResource`, `UntagResource`                                    |
