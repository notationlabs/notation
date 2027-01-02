# Amazon Lightsail

Lightsail sells servers, databases, storage and DNS zones at fixed monthly prices. These resources manage its servers, disks, databases, snapshots, load balancers, certificates, container images and DNS zones.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                  | Manages                                                 | Status       |
| :----------------------------------------------------- | :------------------------------------------------------ | :----------- |
| [`LightsailInstance`](#instance)                       | A server                                                | **Untested** |
| [`LightsailDisk`](#disk)                               | A disk that an instance can use                         | **Untested** |
| [`LightsailStaticIp`](#static-ip)                      | A public IPv4 address that stays the same               | **Untested** |
| [`LightsailKeyPair`](#key-pairs)                       | A public key of your own for SSH                        | **Untested** |
| [`LightsailGeneratedKeyPair`](#key-pairs)              | A key pair that Lightsail makes                         | **Untested** |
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

Notation doesn't manage container services or the access keys of buckets. Create them outside Notation and use their names in your code.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/lightsail`.

- **Names are fixed.** Deploy refuses a change of a name, and fails if the name already exists in the account and region.
- **Most settings can't change.** You can change the plan of a bucket, and some settings of a database, an instance, a disk, a static IP and a key pair. Deploy refuses a change of anything else. To make one, declare a new resource with another ID and name.
- **Deploy can't see a change of a fixed setting** that someone makes outside your code. It only checks that the resource still exists.
- **Tags** – Instances, disks and key pairs have `Tags`. Deploy never sets, changes or removes the tags of the others.
- **An interrupted create** – Deploy doesn't take over a resource that exists. If a deploy stopped during a create, check the resource in Lightsail, and delete it only if it is yours.

## Instance

An instance is a server with a fixed monthly price:

```ts [infra/web.ts]
import { LightsailInstance } from "@notation/aws/resources/lightsail";

export const web = new LightsailInstance("web", {
  config: {
    InstanceName: "shop-web",
    AvailabilityZone: "eu-west-1a",
    BlueprintId: "ubuntu_24_04",
    BundleId: "small_3_0",
    KeyPairName: "shop-ops",
    HttpTokens: "required",
    AddOns: [
      {
        addOnType: "AutoSnapshot",
        autoSnapshotAddOnRequest: { snapshotTimeOfDay: "03:00" },
      },
    ],
    Tags: { team: "web" },
  },
});
```

**Destroy deletes the files on the system disk and the automatic snapshots.** Disks that you attached and manual snapshots stay.

| Parameter                                                                   | Description                                                                                            |
| :-------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------- |
| `InstanceName`, `AvailabilityZone`                                          | Required. Fixed                                                                                        |
| `BundleId`                                                                  | Required. The size and price                                                                           |
| `BlueprintId`                                                               | The operating system or app. Set either this or a snapshot                                             |
| `InstanceSnapshotName`                                                      | The manual snapshot that the instance is a copy of                                                     |
| `SourceInstanceName`                                                        | The instance whose automatic snapshot to copy, with `RestoreDate` or `UseLatestRestorableAutoSnapshot` |
| `KeyPairName`                                                               | The [key pair](#key-pairs) for SSH. Fixed                                                              |
| `UserData`                                                                  | A script that runs at the first start                                                                  |
| `IpAddressType`                                                             | `"dualstack"`, `"ipv4"` or `"ipv6"`                                                                    |
| `HttpTokens`, `HttpEndpoint`, `HttpPutResponseHopLimit`, `HttpProtocolIpv6` | Access to the metadata of the instance                                                                 |
| `AddOns`                                                                    | Automatic snapshots, and `StopInstanceOnIdle`. Without it, deploy leaves the add-ons alone             |
| `Tags`                                                                      | An object. Deploy removes a tag that isn't in your code                                                |

The outputs are `Arn`, `PublicIpAddress`, `PrivateIpAddress`, `Ipv6Addresses` and `Username`. The public address changes when the instance stops and starts, unless it has a [static IP](#static-ip).

- **Size** – Deploy can't change `BundleId`. Change it in Lightsail, then set the new value in your code. You can also make a snapshot, and declare another instance from it.
- **`ipv6`** – A change to or from it changes the bundle and the price, so deploy refuses it in the same way.
- **Script** – `UserData` must be a [credential](../../core/secrets.md), because a script can contain a secret. Deploy uses it only when it creates the instance. A later change has no effect.
- **Start and stop** – Deploy does neither. It accepts an instance that someone stopped.
- **Settings that you can't remove** – Lightsail has no call that resets `IpAddressType` or the metadata settings. Set another value instead.

Deploy doesn't manage the firewall. A new instance has the open ports that Lightsail gives it. You can't set a custom image, or map the disks of a snapshot to other names.

## Disk

```ts [infra/web.ts]
import { LightsailDisk } from "@notation/aws/resources/lightsail";

export const files = new LightsailDisk("files", {
  config: {
    DiskName: "shop-files",
    AvailabilityZone: "eu-west-1a",
    SizeInGb: 32,
    AttachedTo: web.outputRef("InstanceName"),
    Path: "/dev/xvdf",
  },
});
```

**Destroy deletes the files on the disk and its automatic snapshots.** Manual snapshots stay. Format and mount a new disk yourself, in the instance.

`AttachedTo` and `Path` go together. Without them, deploy leaves an attachment that someone else made as it is. If you remove them from your code, deploy detaches the disk.

**Deploy detaches a disk only from a stopped instance**, because a running one can lose files. This also applies to a destroy. Unmount the disk and stop the instance in Lightsail first.

The size and the name are fixed. To get a larger disk, make a snapshot and declare another disk with `DiskSnapshotName`. `SourceDiskName` copies an automatic snapshot instead, and needs `RestoreDate` or `UseLatestRestorableAutoSnapshot`. `AddOns` takes `AutoSnapshot`, as for an instance, and `Tags` is an object.

Deploy can't format or mount a disk for Lightsail for Research.

## Static IP

A static IP is a public IPv4 address that stays the same when an instance stops and starts:

```ts [infra/web.ts]
import { LightsailStaticIp } from "@notation/aws/resources/lightsail";

export const address = new LightsailStaticIp("address", {
  config: {
    StaticIpName: "shop-web",
    AttachedTo: web.outputRef("InstanceName"),
  },
});
```

`address.outputRef("IpAddress")` is the address.

**Destroy gives the address back to AWS, and you can't get it again.** Change your DNS records first.

If `AttachedTo` changes, deploy detaches the address and attaches it to the other instance. It is unreachable for a short time. Without `AttachedTo`, deploy leaves an attachment that someone else made as it is. AWS charges for an address that isn't attached.

## Key pairs

`LightsailKeyPair` uploads a public key of your own:

```ts [infra/keys.ts]
import { LightsailKeyPair } from "@notation/aws/resources/lightsail";

export const ops = new LightsailKeyPair("ops", {
  config: {
    KeyPairName: "shop-ops",
    PublicKeyBase64: "ssh-rsa AAAAB3NzaC1yc2E...",
  },
});
```

Notation and Lightsail never get the private key. Deploy refuses a private key in `PublicKeyBase64`.

`LightsailGeneratedKeyPair` lets Lightsail make both keys. Lightsail returns the private key only once. It is the credential `PrivateKeyBase64`, so store it in the same deploy:

```ts [infra/keys.ts]
import { LightsailGeneratedKeyPair } from "@notation/aws/resources/lightsail";
import { SystemsManagerParameter } from "@notation/aws/resources/ssm";

export const robot = new LightsailGeneratedKeyPair("robot", {
  config: { KeyPairName: "shop-robot" },
});

export const robotKey = new SystemsManagerParameter("robot-key", {
  config: {
    Name: "/shop/robot-key",
    Type: "SecureString",
    Value: robot.credentials.PrivateKeyBase64,
  },
});
```

State never holds the private key. **If nothing stores it in the deploy that creates the key pair, it is lost.** Declare another key pair with a new ID and name then.

Only `Tags` can change. An instance keeps the key that it was created with, also after you destroy the key pair.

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

| Resource                  | Permissions                                                                                                                            |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------- |
| Instance                  | `CreateInstances`, `CreateInstancesFromSnapshot`, `GetInstance`, `UpdateInstanceMetadataOptions`, `SetIpAddressType`, `DeleteInstance` |
| Disk                      | `CreateDisk`, `CreateDiskFromSnapshot`, `GetDisk`, `AttachDisk`, `DetachDisk`, `DeleteDisk`, `GetInstance`                             |
| Static IP                 | `AllocateStaticIp`, `GetStaticIp`, `AttachStaticIp`, `DetachStaticIp`, `ReleaseStaticIp`, `GetInstance`                                |
| Key pairs                 | `ImportKeyPair`, `CreateKeyPair`, `GetKeyPair`, `DeleteKeyPair`                                                                        |
| Instance, disk, key pairs | `TagResource`, `UntagResource`, and `EnableAddOn` and `DisableAddOn` for add-ons                                                       |
| Bucket                    | `CreateBucket`, `GetBuckets`, `UpdateBucketBundle`, `DeleteBucket`                                                                     |
| Database                  | `CreateRelationalDatabase`, `GetRelationalDatabase`, `UpdateRelationalDatabase`, `DeleteRelationalDatabase`                            |
| Instance snapshot         | `CreateInstanceSnapshot`, `GetInstanceSnapshot`, `DeleteInstanceSnapshot`                                                              |
| Disk snapshot             | `CreateDiskSnapshot`, `GetDiskSnapshot`, `DeleteDiskSnapshot`                                                                          |
| Database snapshot         | `CreateRelationalDatabaseSnapshot`, `GetRelationalDatabaseSnapshot`, `DeleteRelationalDatabaseSnapshot`                                |
| Load balancer             | `CreateLoadBalancer`, `GetLoadBalancer`, `DeleteLoadBalancer`                                                                          |
| Certificate               | `CreateCertificate`, `GetCertificates`, `DeleteCertificate`                                                                            |
| Load balancer certificate | `CreateLoadBalancerTlsCertificate`, `GetLoadBalancerTlsCertificates`, `DeleteLoadBalancerTlsCertificate`                               |
| DNS zone                  | `CreateDomain`, `GetDomains`, `DeleteDomain`                                                                                           |
| Container image           | `RegisterContainerImage`, `GetContainerImages`, `DeleteContainerImage`                                                                 |
| Contact method            | `CreateContactMethod`, `GetContactMethods`, `DeleteContactMethod`                                                                      |
