# Amazon Elastic VMware Service

Amazon Elastic VMware Service (EVS) runs VMware Cloud Foundation on EC2 servers in your VPC. An environment is the network for it. Servers and Windows Server licences belong to an environment.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production virtual machines first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`EVSEnvironmentHost`](#host) | A server of an environment | **Untested** |
| [`EVSVmEntitlement`](#windows-server-entitlement) | The Windows Server licence of a virtual machine | **Untested** |
| [`EVSEnvironment`](#environment) | The network that VMware Cloud Foundation uses | **Untested** |

Amazon EVS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-evs")
```

Import the classes from `@notation/aws/resources/evs`. Notation doesn't manage connectors, so create them outside Notation and use their IDs.

## Environment

An environment creates a network (VLAN) in your VPC for each part of VMware Cloud Foundation (VCF):

```ts [infra/vmware.ts]
import { EVSEnvironment } from "@notation/aws/resources/evs";

export const vmware = new EVSEnvironment("vmware", {
  config: {
    EnvironmentName: "vmware",
    VcfVersion: "SELF_DEPLOYED", // ← you install VCF yourself
    TermsAccepted: true,
    VpcId: "vpc-0123456789abcdef0",
    ServiceAccessSubnetId: "subnet-0123456789abcdef0",
    InitialVlans: {
      vmkManagement: { cidr: "10.0.10.0/24" },
      vmManagement: { cidr: "10.0.11.0/24" },
      vMotion: { cidr: "10.0.12.0/24" },
      vSan: { cidr: "10.0.13.0/24" },
      vTep: { cidr: "10.0.14.0/24" },
      edgeVTep: { cidr: "10.0.15.0/24" },
      nsxUplink: { cidr: "10.0.16.0/24" },
      hcx: { cidr: "10.0.17.0/24" },
      expansionVlan1: { cidr: "10.0.18.0/24" },
      expansionVlan2: { cidr: "10.0.19.0/24" },
    },
  },
});
```

**Only `SELF_DEPLOYED` works.** For the other versions, AWS needs your VMware licence keys. Notation would store these as plain text, so it has no parameter for them. Leave out `ConnectivityInfo`, `Hosts`, `VcfHostnames` and `SiteId` as well, because AWS only takes them for the other versions. Add servers with [`EVSEnvironmentHost`](#host).

- `TermsAccepted: true` accepts the terms of AWS and VMware for VCF, so read these first.
- Only `Tags` can change.
- Deploy waits until the environment is ready, which can take half an hour.
- **If a deploy is interrupted while it creates the environment, look in AWS before you deploy again.** EVS can create a second environment for the same request.

Before you destroy the environment, delete all its hosts and connectors. The destroy also deletes its networks.

## Host

This adds a bare metal server to an environment:

```ts [infra/vmware.ts]
import { EVSEnvironmentHost } from "@notation/aws/resources/evs";

export const host5 = new EVSEnvironmentHost("vmware:host-5", {
  config: {
    EnvironmentId: "env-a1b2c3d4e5",
    HostName: "esx05",
    KeyName: "vmware-admin",
    InstanceType: "i4i.metal",
  },
});
```

**AWS bills each host while it exists.** The DNS records of the host, in both directions, must resolve before you deploy. Deploy waits until EVS has created the host, which takes about 9 minutes. Then add the host to a cluster with the VMware tools, because EVS doesn't.

**Destroying a host can lose virtual machines.** It also deletes the data on the instance store volumes of the server. Before you remove the resource from your code, move the virtual machines away, remove the host from its cluster and decommission it in VMware Cloud Foundation. Deploy doesn't check this.

A host can't change. To change one, declare another host and remove the old one. Set `PlacementGroupId` or `DedicatedHostId`, but not both. `EsxVersion` is the default version of the environment unless you set it. The output `Ec2InstanceId` is the server in EC2.

## Windows Server entitlement

An entitlement covers a virtual machine with a Windows Server licence from AWS:

```ts [infra/vmware.ts]
import { EVSVmEntitlement } from "@notation/aws/resources/evs";

export const reports = new EVSVmEntitlement("vmware:reports-licence", {
  config: {
    EnvironmentId: "env-a1b2c3d4e5",
    ConnectorId: "cnctr-a1b2c3d4e5", // ← a vCenter connector
    Type: "WINDOWS_SERVER",
    VmId: "vm-1024", // ← the ID of the virtual machine in vCenter
  },
});
```

The connector must be active and have passed its reachability check. The virtual machine must run Windows Server 2016 or later. If EVS refuses it, deploy fails. Fix the cause, destroy the entitlement and deploy again.

An entitlement can't change. Destroy ends the licence, and leaves the virtual machine as it is.

## Permissions

Deploy needs these permissions of `evs`:

| Resource | Permissions |
| :--- | :--- |
| Host | `CreateEnvironmentHost`, `ListEnvironmentHosts`, `DeleteEnvironmentHost` |
| Entitlement | `CreateEntitlement`, `ListVmEntitlements`, `DeleteEntitlement` |
| Environment | `CreateEnvironment`, `GetEnvironment`, `DeleteEnvironment`, `ListTagsForResource`, `TagResource`, `UntagResource` |
