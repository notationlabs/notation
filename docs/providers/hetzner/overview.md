# Hetzner Overview

`@notation/hetzner` manages [Hetzner Cloud](https://www.hetzner.com/cloud) servers, volumes, networks, firewalls, load balancers, IP addresses, certificates and DNS zones.

> **Every resource is Untested.** They only follow the documentation of Hetzner, so try them in a project that holds nothing important. Notation refuses a change that would replace one of them.

## Credentials

Deploy reads `HCLOUD_TOKEN`. Create a token with read and write permission in the [Hetzner Console](https://console.hetzner.com) under **Security** → **API Tokens**.

```sh [Terminal]
read -rs HCLOUD_TOKEN && export HCLOUD_TOKEN
```

A token belongs to one Hetzner project. **Always deploy a stage with a token of the same project.** With a token of another project, Hetzner doesn't find the resources. Deploy would then take them for deleted and create them again, and `notation destroy` could report a resource as deleted that still exists.

## Run a server

Hetzner bills a server and a volume for as long as they exist, even while the server is off.

```ts [infra/web.ts]
import { compute, firewalls, networks } from "@notation/hetzner/resources";

export const key = new compute.SshKey("sshkey:admin", {
  config: {
    SshKeyName: "admin",
    PublicKey: "ssh-ed25519 AAAA... admin@example.com",
  },
});

export const network = new networks.Network("network:web", {
  config: {
    NetworkName: "web",
    IpRange: "10.0.0.0/16",
    Subnets: [
      { type: "cloud", ip_range: "10.0.1.0/24", network_zone: "eu-central" },
    ],
  },
});

export const firewall = new firewalls.Firewall("firewall:web", {
  config: {
    FirewallName: "web",
    Rules: [
      {
        direction: "in",
        protocol: "tcp",
        port: "443",
        source_ips: ["0.0.0.0/0", "::/0"],
      },
    ],
  },
});

export const web = new compute.Server("server:web", {
  config: {
    ServerName: "web",
    ServerType: "cx23",
    Image: "ubuntu-24.04",
    Location: "fsn1",
    SshKeys: [key.outputRef("SshKeyName")],
    Networks: [network.outputRef("NetworkId")],
    Firewalls: [{ firewall: firewall.outputRef("FirewallId") }],
  },
});
```

- **Address** – The server's addresses are in its outputs `Ipv4Address`, `Ipv6Network` and `PrivateNet`.
- **`SshKeys`** – A server needs at least one. Without a key, Hetzner makes a root password, which Notation doesn't pass on.
- **Changes** – Notation can change a server's name and labels, and refuses every other change. Hetzner has to switch a server off to change its type, and a new image deletes the disk. Add a server with another ID, and remove the old one when nothing uses it.
- **`UserData`** – Plans hide it. But state holds it as text unless it comes from `sources.Env`, so don't write a secret into the config.

## What Notation can't manage yet

Some settings can only be given when a resource is created. Deploy refuses a later change, and doesn't notice if someone makes it in Hetzner:

- the subnets and routes of a network
- the services and targets of a load balancer
- the networks, volumes and firewalls of a server
- the server that a volume or an IP address belongs to

Deploy also doesn't notice if someone changes the rules of a firewall, the records of a record set, or the primary nameservers of a zone. It sends them again when the config changes.

## Before you remove something

- Notation can't remove a resource with delete protection. Turn the protection off in Hetzner first.
- Hetzner doesn't delete a volume while it is attached to a server, or a firewall while a server uses it. Notation waits until a server of the same stage is gone.

## After a deploy that stopped

If a deploy stops before Hetzner has answered, for example because of a lost connection, look for a resource that nobody uses before you deploy again. Otherwise the next deploy can create a second one, and both can cost money.

## Resources

| Resource                                         | Description                                                                          |
| :----------------------------------------------- | :----------------------------------------------------------------------------------- |
| `compute.Server`                                 | A virtual machine                                                                    |
| `compute.Image`                                  | A snapshot of a server's disk                                                        |
| `compute.SshKey`, `compute.PlacementGroup`       | A public SSH key for new servers, and a group of servers that run on different hosts |
| `volumes.Volume`                                 | A disk that can grow but not shrink                                                  |
| `networks.Network`                               | A private network                                                                    |
| `firewalls.Firewall`                             | Which traffic reaches servers                                                        |
| `loadBalancers.LoadBalancer`                     | Spreads traffic over servers                                                         |
| `primaryIps.PrimaryIp`, `floatingIps.FloatingIp` | An address that stays when its server goes                                           |
| `certificates.Certificate`                       | A TLS certificate that you upload, or that Hetzner gets from Let's Encrypt           |
| `dns.Zone`, `dns.RecordSet`                      | A DNS zone, and the records of one name and type                                     |
