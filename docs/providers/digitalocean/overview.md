# DigitalOcean Overview

`@notation/digitalocean` manages [DigitalOcean](https://www.digitalocean.com) Droplets, volumes, networks, load balancers, databases, Kubernetes clusters, domains and more.

> **Every resource is Untested.** They only follow the documentation of DigitalOcean, so try them in a team that holds nothing important. Notation refuses a change that would replace one of them.

## Credentials

Deploy reads `DIGITALOCEAN_TOKEN`. Create a [personal access token](https://docs.digitalocean.com/reference/api/create-personal-access-token/) for the team.

```sh [Terminal]
read -rs DIGITALOCEAN_TOKEN && export DIGITALOCEAN_TOKEN
```

- **Always deploy a stage with a token of the same team.** DigitalOcean answers 403 if the token lacks a scope, and 404 if it doesn't find the resource. So deploy takes a 404 for a deleted resource. With a token of another team, it would create everything again, and `notation destroy` could report a resource as deleted that still exists.
- **Databases** – DigitalOcean only returns passwords to a token with the scope `database:view_credentials`. Without it, the deploy of a database fails after DigitalOcean has made it.

## Run a Droplet

DigitalOcean bills a Droplet and a volume for as long as they exist, even while the Droplet is off.

```ts [infra/web.ts]
import { droplets, networking } from "@notation/digitalocean/resources";

export const network = new networking.Vpc("vpc:web", {
  config: { VpcName: "web", Region: "ams3" },
});

export const web = new droplets.Droplet("droplet:web", {
  config: {
    DropletName: "web",
    Region: "ams3",
    Size: "s-1vcpu-1gb",
    Image: "ubuntu-24-04-x64",
    VpcUuid: network.outputRef("VpcId"),
  },
});

export const firewall = new networking.Firewall("firewall:web", {
  config: {
    FirewallName: "web",
    DropletIds: [web.outputRef("DropletId")],
    InboundRules: [
      {
        protocol: "tcp",
        ports: "443",
        sources: { addresses: ["0.0.0.0/0", "::/0"] },
      },
    ],
    OutboundRules: [
      {
        protocol: "tcp",
        ports: "all",
        destinations: { addresses: ["0.0.0.0/0", "::/0"] },
      },
      {
        protocol: "udp",
        ports: "all",
        destinations: { addresses: ["0.0.0.0/0", "::/0"] },
      },
    ],
  },
});
```

- **Address** – The Droplet's addresses are in its output `Networks`.
- **Changes** – Notation can't change a Droplet yet, and refuses every change. DigitalOcean has to switch a Droplet off to resize it, for example. Add a Droplet with another ID, and remove the old one when nothing uses it. Deploy doesn't notice changes that someone makes in DigitalOcean.
- **Traffic** – A firewall should also say which traffic may leave the Droplet, as in the example.
- **`UserData`** – Plans hide it. But state holds it as text unless it comes from `sources.Env`, so don't write a secret into the config.

## Create a database

```ts [infra/database.ts]
import { databases } from "@notation/digitalocean/resources";

export const cluster = new databases.Cluster("cluster:main", {
  config: {
    ClusterName: "main",
    Engine: "pg",
    Version: "17",
    Region: "ams3",
    Size: "db-s-1vcpu-1gb",
    NumNodes: 1,
  },
});

export const shop = new databases.Database("database:shop", {
  config: {
    DatabaseClusterUuid: cluster.outputRef("ClusterId"),
    DatabaseName: "shop",
  },
});
```

Another resource takes the address with the password as `cluster.credentials.ConnectionUri`, or the password alone as `cluster.credentials.ConnectionPassword`. Notation never writes them to state.

- **Version** – A new version upgrades the cluster. DigitalOcean can't go back to an older one.
- **Certificates** – A user of a Kafka cluster also gets a certificate. Notation doesn't pass it on. Get it from DigitalOcean.

## Kubernetes

- **Node pools** – A cluster needs at least one pool in `NodePools`. Notation can't change that pool later. Manage each further pool as a `kubernetes.NodePool`, and never the same pool in both places.
- **Autoscaling** – `kubernetes.NodePool` can't scale by itself. Don't turn autoscaling on in DigitalOcean for such a pool, because the next deploy would set `Count` back and remove nodes. A pool in the cluster's `NodePools` can have `auto_scale`.
- **Settings with several values** – Write out every value of `Sso`, `ControlPlaneFirewall`, `MaintenancePolicy` and `ClusterAutoscalerConfiguration`. If DigitalOcean fills in a value that the config leaves out, each deploy updates the cluster again.
- **Removal** – `notation destroy` deletes the cluster, but not the load balancers and volumes that its workloads made. Delete those in DigitalOcean, because they keep costing money.

## Apps

`apps.App` takes an [app spec](https://docs.digitalocean.com/products/app-platform/reference/app-spec/) as `Spec`. Notation hides the values of `envs` and the passwords in it in plans and state. At DigitalOcean, only a variable with `type: "SECRET"` is hidden. Set variables for each component, because `Spec` doesn't take `envs` for the whole app.

Deploy is done when DigitalOcean has accepted the spec. It doesn't wait until the app runs, so check the app in DigitalOcean.

## What deploy doesn't notice

DigitalOcean adds values of its own to some settings. Deploy sends these settings when the config changes, but doesn't notice if someone changes them in DigitalOcean:

- the rules of a firewall
- `ForwardingRules`, `HealthCheck`, `StickySessions`, `Firewall`, `Domains` and `GlbSettings` of a load balancer
- `Tags` of a Kubernetes cluster or node pool
- `Config` and `DropletTemplate` of an autoscale pool
- `Data` of a DNS record
- `Purpose` of a project
- `Spec` of an app
- `Vpcs` of a NAT gateway
- `Alerts` of an alert policy, and `Notifications` of an uptime alert

It also doesn't notice changes to a setting that Notation can't change.

## Remove a network

DigitalOcean refuses to delete a VPC that still has members, and a volume that is still attached. Notation waits until Droplets, load balancers and databases are gone. If `notation destroy` still fails there, run it again after a few minutes.

## After a deploy that stopped

If a deploy stops before DigitalOcean has answered, for example because of a lost connection, look for a resource that nobody uses before you deploy again. Otherwise the next deploy creates a second one, and both can cost money.

## Resources

| Resource                                                                                   | Description                                                                                                                                              |
| :----------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account.SshKey`                                                                           | A public SSH key for new Droplets                                                                                                                        |
| `droplets.Droplet`                                                                         | A virtual machine                                                                                                                                        |
| `droplets.AutoscalePool`                                                                   | A group of Droplets that grows and shrinks.                                                                                                              |
| `volumes.Volume`, `volumes.Snapshot`                                                       | A disk, and a copy of one. A disk can grow but not shrink. One from a snapshot needs at least the snapshot's size. Notation can't attach it to a Droplet |
| `networking.Vpc`, `networking.VpcPeering`                                                  | A private network, and a connection between two                                                                                                          |
| `networking.Firewall`, `networking.LoadBalancer`                                           | Which traffic reaches Droplets, and how it is spread over them                                                                                           |
| `networking.NatGateway`                                                                    | Gives Droplets without a public address access to the internet. Notation doesn't return the gateway's own address yet                                    |
| `networking.ReservedIp`                                                                    | An address that stays when its Droplet goes. Notation can't move it to another Droplet                                                                   |
| `databases.Cluster`, `databases.Replica`                                                   | A managed database, and a copy of it for reading                                                                                                         |
| `databases.Database`, `databases.User`, `databases.ConnectionPool`, `databases.KafkaTopic` | What belongs to a cluster                                                                                                                                |
| `kubernetes.Cluster`, `kubernetes.NodePool`                                                | A Kubernetes cluster and its pools of nodes                                                                                                              |
| `domains.Domain`, `domains.Record`                                                         | A DNS zone and its records                                                                                                                               |
| `certificates.Certificate`, `cdn.Endpoint`                                                 | A TLS certificate that you upload (`Type: "custom"`), and a CDN in front of a Spaces bucket. Let's Encrypt certificates aren't supported                 |
| `spaces.Key`, `registry.ContainerRegistry`                                                 | An access key for Spaces, and a registry for container images                                                                                            |
| `functions.Namespace`, `functions.Trigger`                                                 | Where functions run, and when                                                                                                                            |
| `apps.App`                                                                                 | An app that DigitalOcean builds and runs from a spec                                                                                                     |
| `uptime.Check`, `uptime.Alert`, `monitoring.AlertPolicy`                                   | A check that a website answers, and messages about its failures or about busy Droplets                                                                   |
| `projects.Project`, `tags.Tag`                                                             | A group of resources, and a label                                                                                                                        |
