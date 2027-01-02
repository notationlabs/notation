# AWS Directory Service

AWS Directory Service runs Microsoft Active Directory for you. These resources change the settings of a directory that already exists.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`DirectoryServiceTrust`](#trust) | The AWS side of a trust with another domain | **Untested** |
| [`DirectoryServiceConditionalForwarder`](#conditional-forwarder) | Where a directory sends DNS queries for another domain | **Untested** |
| [`DirectoryServiceLogSubscription`](#log-subscription) | The security logs of a directory in CloudWatch Logs | **Untested** |
| [`DirectoryServiceSnapshot`](#snapshot) | A backup of a directory | **Untested** |
| [`DirectoryServiceClientAuthentication`](#client-authentication) | Sign-in with smart cards | **Untested** |
| [`DirectoryServiceCaEnrollmentPolicy`](#certificate-enrollment) | Automatic certificates from a private CA | **Untested** |
| [`DirectoryServiceDirectoryDataAccess`](#data-access) | The API that manages users and groups | **Untested** |

Directory Service is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-directory-service")
```

Import the classes from `@notation/aws/resources/directory-service`. Notation doesn't manage directories, so create the directory outside Notation and use its ID. Deploy refuses a setting that is already on, because someone else may have turned it on.

## Trust

A trust lets users of one domain use resources of another. This creates the AWS side of a trust with the domain `corp.example.com`:

```ts [infra/directory.ts]
import { DirectoryServiceTrust } from "@notation/aws/resources/directory-service";
import { sources } from "@notation/std/resources";

const directoryId = "d-1234567890";

const trustPassword = new sources.Env("directory:trust-password", {
  // Without `track`, each deploy would try to replace the trust.
  config: { key: "TRUST_PASSWORD", track: "hmac" },
});

export const corp = new DirectoryServiceTrust("directory:corp", {
  config: {
    DirectoryId: directoryId,
    RemoteDomainName: "corp.example.com",
    TrustPassword: trustPassword.credentials.value,
    TrustDirection: "One-Way: Outgoing",
    TrustType: "Forest",
    SelectiveAuth: "Enabled",
  },
});
```

Set `NOTATION_TRACK_KEY` too, which `track: "hmac"` needs. Then create the other side of the trust in the other domain, with the same password. [Secrets](../../core/secrets.md) describes sources and `track`. Only `SelectiveAuth` can change later.

The directory also needs a conditional forwarder for the other domain. Declare it as [its own resource](#conditional-forwarder). `ConditionalForwarderIpAddrs` and `ConditionalForwarderIpv6Addrs` of the trust can create one too, but **deploy doesn't change or delete a forwarder that the trust created**.

Destroy removes the AWS side only. Remove the other side yourself.

## Conditional forwarder

This sends DNS queries for `corp.example.com` to the DNS servers of that domain:

```ts [infra/directory.ts]
import { DirectoryServiceConditionalForwarder } from "@notation/aws/resources/directory-service";

export const corpDns = new DirectoryServiceConditionalForwarder("directory:corp-dns", {
  config: {
    DirectoryId: directoryId,
    RemoteDomainName: "corp.example.com",
    DnsIpAddrs: ["10.0.0.10", "10.0.0.11"],
  },
});
```

Write the domain without a dot at the end. You can change `DnsIpAddrs` and `DnsIpv6Addrs`, but deploy refuses to remove one of them after you set it, because AWS doesn't document how.

## Log subscription

This sends the security logs of the domain controllers to a log group:

```ts [infra/directory.ts]
import { DirectoryServiceLogSubscription } from "@notation/aws/resources/directory-service";

export const securityLogs = new DirectoryServiceLogSubscription("directory:logs", {
  config: { DirectoryId: directoryId, LogGroupName: "/directory/corp" },
});
```

First create the log group, and a CloudWatch Logs resource policy that gives Directory Service `logs:CreateLogStream` and `logs:PutLogEvents` on it. A directory has one subscription, and its log group can't change. Destroy stops the logs, and leaves the log group and its events.

## Snapshot

A snapshot is a backup of a directory at one moment:

```ts [infra/directory.ts]
import { DirectoryServiceSnapshot } from "@notation/aws/resources/directory-service";

export const beforeTrust = new DirectoryServiceSnapshot("directory:before-trust", {
  config: { DirectoryId: directoryId, Name: "Before the trust" },
});
```

Deploy waits until the snapshot is complete. **When you remove the resource from your code, deploy deletes the backup.** A directory can have 5 manual snapshots, and AWS can't restore one that is older than 180 days. AD Connector has no snapshots.

## Client authentication

This lets users sign in with a smart card. AWS needs at least one registered certificate first:

```ts [infra/directory.ts]
import { DirectoryServiceClientAuthentication } from "@notation/aws/resources/directory-service";

export const smartCards = new DirectoryServiceClientAuthentication("directory:smart-cards", {
  config: { DirectoryId: directoryId, Type: "SmartCard" },
});
```

AWS's reference only describes `"SmartCard"`, although its API also lists `"SmartCardOrPassword"`. After a destroy, users can no longer sign in with a smart card.

## Certificate enrollment

Computers in the domain can get certificates from a private CA through a connector:

```ts [infra/directory.ts]
import { DirectoryServiceCaEnrollmentPolicy } from "@notation/aws/resources/directory-service";

export const certificates = new DirectoryServiceCaEnrollmentPolicy("directory:certificates", {
  config: {
    DirectoryId: directoryId,
    PcaConnectorArn:
      "arn:aws:pca-connector-ad:eu-west-1:123456789012:connector/11111111-2222-3333-4444-555555555555",
  },
});
```

The connector must be active and able to issue certificates. The policy can't change to another connector. Destroy stops new certificates, and existing ones stay valid until they expire.

## Data access

This turns on the Directory Service Data API, which manages users and groups of the directory:

```ts [infra/directory.ts]
import { DirectoryServiceDirectoryDataAccess } from "@notation/aws/resources/directory-service";

export const dataApi = new DirectoryServiceDirectoryDataAccess("directory:data-api", {
  config: { DirectoryId: directoryId },
});
```

**Destroy turns the API off for everyone who uses this directory.** The users and groups stay.

For certificate enrollment and data access, deploy checks that the setting is off before it turns it on. If someone else turns it on between the two calls, deploy can take it over.

## Permissions

Deploy needs these permissions of `ds`:

| Resource | Permissions |
| :--- | :--- |
| Trust | `CreateTrust`, `DescribeTrusts`, `UpdateTrust`, `DeleteTrust` |
| Conditional forwarder | `CreateConditionalForwarder`, `DescribeConditionalForwarders`, `UpdateConditionalForwarder`, `DeleteConditionalForwarder` |
| Log subscription | `CreateLogSubscription`, `ListLogSubscriptions`, `DeleteLogSubscription` |
| Snapshot | `CreateSnapshot`, `DescribeSnapshots`, `DeleteSnapshot` |
| Client authentication | `EnableClientAuthentication`, `DescribeClientAuthenticationSettings`, `DisableClientAuthentication` |
| Certificate enrollment | `EnableCAEnrollmentPolicy`, `DescribeCAEnrollmentPolicy`, `DisableCAEnrollmentPolicy` |
| Data access | `EnableDirectoryDataAccess`, `DescribeDirectoryDataAccess`, `DisableDirectoryDataAccess` |
