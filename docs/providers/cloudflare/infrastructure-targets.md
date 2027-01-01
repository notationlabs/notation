# Infrastructure Targets

Access for Infrastructure lets people connect to private servers, for example with SSH, after they log in to Cloudflare Access. An infrastructure target tells Access about a server, by its IP addresses or by its hostname. Notation manages the targets, and the [Access applications](./access.md#a-policy-for-one-application) that select them.

Deploying a target requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Zero Trust Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a target

Declare a target with `infrastructureTargets.InfrastructureTarget` from `@notation/cloudflare/resources`. This target is a database server in an office. Its [virtual network](./tunnels.md#virtual-network) is declared in the same code:

```ts [infra/office.ts]
import { deployment } from "@notation/core";
import { infrastructureTargets, tunnels } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const officeNetwork = new tunnels.TunnelVirtualNetwork("network:office", {
  config: {
    VirtualNetworkName: `${app}--${stage}--office`,
    Comment: "Office in Leeds",
  },
});

export const database = new infrastructureTargets.InfrastructureTarget(
  "target:database",
  {
    config: {
      Hostname: `${app}--${stage}--database`, // ← a label, not a DNS name
      Ip: {
        ipv4: {
          ip_addr: "10.0.0.7",
          virtual_network_id: officeNetwork.outputRef("VirtualNetworkId"),
        },
      },
      Tags: { env: stage },
    },
  },
);
```

`virtual_network_id` is required. To use the account's default network, copy its ID from the Cloudflare dashboard. Each address in a virtual network can belong to only one target.

Before users can connect, you also need:

- **A route to the server.** A target doesn't make one. Declare a [`TunnelRoute`](./tunnels.md#route) whose range has the address.
- **An infrastructure application in Access.** Declare an [`AccessApplication`](./access.md#a-policy-for-one-application) that selects the target by its `Hostname` or its `Tags`. An `AccessApplicationPolicy` with `ConnectionRules` decides who gets in.

## Use a hostname instead of an address

Set `TargetType` to `"hostname"` for a server that users reach by its name, and leave out `Ip`:

```ts [infra/office.ts]
export const payroll = new infrastructureTargets.InfrastructureTarget(
  "target:payroll",
  {
    config: {
      Hostname: "payroll.internal",
      TargetType: "hostname",
    },
  },
);
```

Here `Hostname` is the name that users connect to, and it must be unique among the account's hostname targets. Users can't reach the server until a [`TunnelHostnameRoute`](./tunnels.md#hostname-route) covers the name. Access uses the target only for connections to this exact name, and not for connections to the server's IP address.

## Change or delete a target

Deploy changes the hostname, the addresses and the tags in place. It also sets them back if someone changed them outside Notation. A change applies to new connections, and existing connections continue until they close.

- **A new `Hostname`** doesn't change your Access applications. An application that selects the old name stops matching the target. Add the new name to the application first.
- **A new `TargetType`** replaces the target. Deploy deletes the old target before it creates the new one, so users can't connect to the server in between. To avoid this, declare a second target, update your applications, and then remove the first one. Add or remove `Ip` in the same change. `notation plan` and deploy fail before any change when the params don't fit the new type. They don't check whether another target already has the address or the hostname, or whether Cloudflare reserves the hostname. If Cloudflare refuses the new target for such a reason, the old one is already gone.
- **A change to `CLOUDFLARE_ACCOUNT_ID`** always fails, because a target can't move to another account. Set it back, or deploy to another stage.

An update replaces all tags of the target. If you also manage its tags with Cloudflare's Resource Tagging API, deploy overwrites them.

When you remove a target from your code, deploy deletes it and leaves its routes as they are.

## Targets that already exist

Deploy never takes over an existing target. The create fails if another target has the same address in the same virtual network, or if another hostname target has the same hostname.

The same error appears when an earlier deploy stopped while it created the target. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`infrastructureTargets.InfrastructureTarget` (`cloudflare/infrastructure-targets/InfrastructureTarget`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `Hostname` | Required. For an IP target, a label of at most 253 characters without underscores, which doesn't have to be unique. For a hostname target, the hostname that users connect to, of at most 255 characters, which can't be an IP address. Write it in lowercase |
| `Ip` | The addresses of an IP target, as `ipv4`, `ipv6` or both. Required, unless `TargetType` is `"hostname"`. A hostname target can't have it |
| `Tags` | Key-value tags that applications can select the target by. Defaults to none |
| `TargetType` | Immutable. `"ip"` or `"hostname"`. Defaults to `"ip"` |

`ipv4` and `ipv6` each have these members:

| Member | Description |
| :--- | :--- |
| `ip_addr` | Required address. Write IPv6 in lowercase and in its shortest form, such as `fd00::7` |
| `virtual_network_id` | Required ID of the virtual network that has the address |

The output `TargetId` is the ID that Cloudflare gives the target.

Cloudflare allows 5,000 targets for an account.
