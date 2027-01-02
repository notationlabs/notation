# Amazon Lightsail

Lightsail sells servers, databases, storage and DNS zones at fixed monthly prices. These resources manage some of its storage, databases, snapshots, load balancers, certificates, container images and DNS zones.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                  | Manages                                                 | Status       |
| :----------------------------------------------------- | :------------------------------------------------------ | :----------- |
| [`LightsailBucket`](#bucket)                           | A bucket that stores files                              | **Untested** |
| [`LightsailRelationalDatabase`](#database)             | A MySQL or PostgreSQL database                          | **Untested** |
| [`LightsailInstanceSnapshot`](#snapshots)              | A copy of a server and its disks                        | **Untested** |
| [`LightsailDiskSnapshot`](#snapshots)                  | A copy of a disk                                        | **Untested** |
| [`LightsailRelationalDatabaseSnapshot`](#snapshots)    | A copy of a database                                    | **Untested** |
| [`LightsailLoadBalancer`](#load-balancer)              | A load balancer, without its instances                  | **Untested** |
| [`LightsailCertificate`](#certificates)                | A certificate for a distribution or a container service | **Untested** |
| [`LightsailLoadBalancerTlsCertificate`](#certificates) | A certificate for a load balancer                       | **Untested** |
| [`LightsailDomain`](#dns-zone)                         | A DNS zone                                              | **Untested** |
| [`LightsailContainerImage`](#container-image)          | An image that a container service can run               | **Untested** |
| [`LightsailContactMethod`](#contact-method)            | The email address or phone number that gets alarms      | **Untested** |

Lightsail is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-lightsail")
```

Notation doesn't manage instances, disks, container services, key pairs or the access keys of buckets. Create them outside Notation and use their names in your code.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/lightsail`.

- **Names are fixed.** Deploy refuses a change of a name, and fails if the name already exists in the account and region.
- **Most settings can't change.** You can change only the plan of a bucket and some settings of a database. Deploy refuses a change of anything else. To make one, declare a new resource with another ID and name.
- **Deploy can't see a change of a fixed setting** that someone makes outside your code. It only checks that the resource still exists.
- **Tags aren't managed.** Deploy never sets, changes or removes them.

## Bucket

```ts [infra/storage.ts]
import { LightsailBucket } from "@notation/aws/resources/lightsail";

export const uploads = new LightsailBucket("uploads", {
  config: {
    BucketName: "shop-uploads",
    BundleId: "small_1_0",
  },
});
```

`BundleId` is the storage plan. AWS lets you change it once in each monthly billing cycle. `EnableObjectVersioning` turns versioning on when the bucket is created, and can't change afterwards.

**Destroy removes the objects with the bucket.** Notation doesn't force the deletion, so AWS refuses it while the bucket has objects or access keys, or while an instance or a distribution uses it.

Deploy doesn't manage the access rules, CORS rules, access logs or connected instances of a bucket.

## Database

Keep the password in a [credential source](../../core/secrets.md), so that it never reaches the state:

```ts [infra/database.ts]
import { LightsailRelationalDatabase } from "@notation/aws/resources/lightsail";
import { sources } from "@notation/std/resources";

const password = new sources.Env("orders-password", {
  config: { key: "ORDERS_PASSWORD", track: "hmac" },
});

export const orders = new LightsailRelationalDatabase("orders", {
  config: {
    RelationalDatabaseName: "shop-orders",
    RelationalDatabaseBlueprintId: "postgres_16",
    RelationalDatabaseBundleId: "micro_2_0",
    MasterDatabaseName: "orders",
    MasterUsername: "shop",
    MasterUserPassword: password.credentials.value,
    PreferredBackupWindow: "03:00-03:30",
    PreferredMaintenanceWindow: "Sun:04:00-Sun:04:30",
    PubliclyAccessible: false,
  },
});
```

- **What can change** – The password, both windows, `PubliclyAccessible`, and the engine version in `RelationalDatabaseBlueprintId`. Deploy asks AWS to apply a change immediately instead of in the maintenance window, so a new engine version can interrupt the database.
- **Password** – Deploy can't see a password that was changed elsewhere. Each update of the database sets the password from your code again.
- **Deploy doesn't wait** until the database is ready. Check its state in the Lightsail console before you connect.
- **Destroy removes the data and the automatic backups.** Notation doesn't ask AWS to skip the final snapshot, which AWS makes by default. AWS doesn't say what it does when the request has no name for that snapshot, so make a snapshot yourself first.

Deploy doesn't manage the retention of backups, the CA certificate or the parameters of the database engine, and can't restore a database from a snapshot.

## Snapshots

A snapshot copies what it is made from once, when deploy creates it:

```ts [infra/snapshots.ts]
import {
  LightsailDiskSnapshot,
  LightsailInstanceSnapshot,
  LightsailRelationalDatabaseSnapshot,
} from "@notation/aws/resources/lightsail";

export const server = new LightsailInstanceSnapshot("server-v1", {
  config: {
    InstanceSnapshotName: "shop-server-v1",
    FromInstanceName: "shop-server",
  },
});

export const disk = new LightsailDiskSnapshot("disk-v1", {
  config: { DiskSnapshotName: "shop-disk-v1", FromDiskName: "shop-disk" },
});

export const orders = new LightsailRelationalDatabaseSnapshot("orders-v1", {
  config: {
    RelationalDatabaseSnapshotName: "shop-orders-v1",
    FromRelationalDatabaseName: "shop-orders",
  },
});
```

- **Disk snapshot** – Set either `FromDiskName`, or `FromInstanceName` to copy the system disk of an instance.
- **Waiting** – Deploy waits until the snapshot of an instance or a disk is complete. It doesn't wait for the snapshot of a database.
- **Destroy deletes the copied data.** Removing a snapshot from your code does the same.

Deploy can't copy a snapshot from another region.

## Load balancer

```ts [infra/web.ts]
import { LightsailLoadBalancer } from "@notation/aws/resources/lightsail";

export const web = new LightsailLoadBalancer("web", {
  config: {
    LoadBalancerName: "shop-web",
    InstancePort: 80,
    HealthCheckPath: "/health",
  },
});
```

**Deploy doesn't attach instances.** A new load balancer sends its traffic nowhere, until you attach instances in the Lightsail console or with the AWS CLI. Deploy doesn't change them afterwards.

`web.outputRef("DnsName")` is the address of the load balancer. Every setting is fixed. If you change the health check, TLS policy or IP address type in the console, leave your code as it is. Deploy doesn't see the change.

`CertificateName` and `CertificateDomainName` go together, and create a certificate with the load balancer. Use them or a `LightsailLoadBalancerTlsCertificate`, not both for the same certificate.

Destroying the load balancer stops its traffic, and keeps the instances.

## Certificates

`LightsailCertificate` is for a distribution or a container service. `LightsailLoadBalancerTlsCertificate` belongs to one load balancer:

```ts [infra/certificates.ts]
import {
  LightsailCertificate,
  LightsailLoadBalancerTlsCertificate,
} from "@notation/aws/resources/lightsail";

export const site = new LightsailCertificate("site", {
  config: {
    CertificateName: "shop-site",
    DomainName: "example.com",
    SubjectAlternativeNames: ["www.example.com"],
  },
});

export const api = new LightsailLoadBalancerTlsCertificate("api", {
  config: {
    LoadBalancerName: "shop-api",
    CertificateName: "shop-api",
    CertificateDomainName: "api.example.com",
  },
});
```

AWS issues a certificate only after you prove that you own its domains. Deploy doesn't wait for this. Copy the DNS records from the Lightsail console to your DNS zone, then attach the certificate yourself once its status is **Issued**.

If the validation of a load balancer certificate fails or times out, later deploys fail with that status. AWS refuses to delete a `LightsailCertificate` that is attached to a distribution, so detach it first.

## DNS zone

AWS accepts requests about DNS zones only in `us-east-1`, so declare a zone in a stage that deploys there:

```ts [infra/dns.ts]
import { LightsailDomain } from "@notation/aws/resources/lightsail";

export const zone = new LightsailDomain("zone", {
  config: { DomainName: "example.com" },
});
```

Write the name in lowercase. Deploy manages the zone without its records, because AWS doesn't return the ID of a new record.

**Destroy deletes every DNS record in the zone**, also those that you added elsewhere. Move the records to another DNS service first if the domain is in use.

## Container image

Push the image to Lightsail first, then register its digest with the container service:

```ts [infra/web.ts]
import { LightsailContainerImage } from "@notation/aws/resources/lightsail";

export const image = new LightsailContainerImage("web-v1", {
  config: {
    ServiceName: "shop-web",
    Label: "web",
    Digest:
      "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  },
});
```

Nothing can change after the create. Each registration makes a new version, whose name is the output `Image`. For a new image, declare another resource with its own ID.

**Destroy deletes the image.** AWS refuses this while the current deployment uses it. If a deploy stops during the create, look for the image in Lightsail before you deploy again, and delete it if it is yours.

## Contact method

Lightsail sends its alarms to one email address and one phone number for each region:

```ts [infra/alerts.ts]
import { LightsailContactMethod } from "@notation/aws/resources/lightsail";

export const email = new LightsailContactMethod("alerts", {
  config: { Protocol: "Email", ContactEndpoint: "ops@example.com" },
});
```

`Protocol` is `"Email"` or `"SMS"`. Write a phone number in E.164 format, such as `+15555550123`. Deploy fails if the region already has a contact method with this protocol, because every app in the account shares it.

AWS sends nothing to an address until its owner confirms it. Deploy doesn't wait for this. To use another address, destroy the contact method first.

## Permissions

Deploy needs these permissions of `lightsail`:

| Resource                  | Permissions                                                                                                 |
| :------------------------ | :---------------------------------------------------------------------------------------------------------- |
| Bucket                    | `CreateBucket`, `GetBuckets`, `UpdateBucketBundle`, `DeleteBucket`                                          |
| Database                  | `CreateRelationalDatabase`, `GetRelationalDatabase`, `UpdateRelationalDatabase`, `DeleteRelationalDatabase` |
| Instance snapshot         | `CreateInstanceSnapshot`, `GetInstanceSnapshot`, `DeleteInstanceSnapshot`                                   |
| Disk snapshot             | `CreateDiskSnapshot`, `GetDiskSnapshot`, `DeleteDiskSnapshot`                                               |
| Database snapshot         | `CreateRelationalDatabaseSnapshot`, `GetRelationalDatabaseSnapshot`, `DeleteRelationalDatabaseSnapshot`     |
| Load balancer             | `CreateLoadBalancer`, `GetLoadBalancer`, `DeleteLoadBalancer`                                               |
| Certificate               | `CreateCertificate`, `GetCertificates`, `DeleteCertificate`                                                 |
| Load balancer certificate | `CreateLoadBalancerTlsCertificate`, `GetLoadBalancerTlsCertificates`, `DeleteLoadBalancerTlsCertificate`    |
| DNS zone                  | `CreateDomain`, `GetDomains`, `DeleteDomain`                                                                |
| Container image           | `RegisterContainerImage`, `GetContainerImages`, `DeleteContainerImage`                                      |
| Contact method            | `CreateContactMethod`, `GetContactMethods`, `DeleteContactMethod`                                           |
