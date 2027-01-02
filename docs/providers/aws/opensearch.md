# Amazon OpenSearch Service

Amazon OpenSearch Service runs OpenSearch and Elasticsearch clusters, which it calls domains. A domain stores your documents and answers searches. [OpenSearch Serverless](./opensearchserverless.md) is a separate service.

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

`OpenSearchDomain` was tested on AWS with a single node and a public endpoint. A domain in a VPC, a master user and dedicated master nodes are untested.

| Class                                                  | Manages                                             | Status       |
| :----------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`OpenSearchDomain`](#domain)                          | A cluster with its data and settings                | Tested       |
| [`OpenSearchVpcEndpoint`](#vpc-endpoint)               | Private access to a domain from a VPC               | **Untested** |
| [`OpenSearchPackageAssociation`](#package-association) | A dictionary or plugin on a domain                  | **Untested** |
| [`OpenSearchInboundConnection`](#inbound-connection)   | Your acceptance of a connection from another domain | **Untested** |
| [`OpenSearchApplication`](#application)                | A web interface for your domains                    | **Untested** |
| [`OpenSearchIngestionStream`](#ingestion-stream)       | A stream from S3 into an index                      | **Untested** |

OpenSearch Service is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-opensearch")
```

## Domain

Deploy never replaces `OpenSearchDomain`. This one is in a VPC, and encrypts its data:

```ts [infra/search.ts]
import { OpenSearchDomain } from "@notation/aws/resources/opensearch";

export const shop = new OpenSearchDomain("search:shop", {
  config: {
    DomainName: "shop",
    EngineVersion: "OpenSearch_2.19",
    ClusterConfig: { InstanceType: "r6g.large.search", InstanceCount: 2 },
    EBSOptions: { EBSEnabled: true, VolumeType: "gp3", VolumeSize: 100 },
    VPCOptions: {
      SubnetIds: ["subnet-0a1b2c3d4e5f60001"],
      SecurityGroupIds: ["sg-0a1b2c3d4e5f60001"],
    },
    EncryptionAtRestOptions: { Enabled: true },
    NodeToNodeEncryptionOptions: { Enabled: true },
    DomainEndpointOptions: { EnforceHTTPS: true },
    AccessPolicies: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::123456789012:role/shop" },
          Action: "es:ESHttp*",
          Resource: "arn:aws:es:eu-west-1:123456789012:domain/shop/*",
        },
      ],
    },
  },
});
```

The outputs are `Arn`, `DomainId`, `Endpoint`, and for a dual-stack domain `EndpointV2` and `DomainEndpointV2HostedZoneId`. `Endpoint` is a host name without `https://`.

**Destroying a domain deletes its indexes and documents.** Take a manual snapshot first if you need the data. Deploy refuses a domain that already exists.

**Without `VPCOptions`, the endpoint of the domain is on the internet.** `AccessPolicies` then decides who can use it, so don't use the principal `"*"` without a condition.

`DomainName` and `EngineVersion` are required. The names and members of the other settings are those of AWS's [CreateDomain](https://docs.aws.amazon.com/opensearch-service/latest/APIReference/API_CreateDomain.html), with these differences:

| Parameter                                               | Difference                                                                       |
| :------------------------------------------------------ | :------------------------------------------------------------------------------- |
| `AccessPolicies`                                        | An object, and not JSON text                                                     |
| `MasterUserARN`, `MasterUserName`, `MasterUserPassword` | On their own, and not in `AdvancedSecurityOptions`                               |
| `KmsKeyId` in `EncryptionAtRestOptions`                 | The ID or ARN of a key, and not an alias                                         |
| `StartAt` in `MaintenanceSchedules`                     | Text in UTC, such as `"2027-01-31T02:00:00Z"`                                    |
| `Tags`                                                  | An object, such as `{ team: "shop" }`. Deploy removes a tag that it doesn't have |

### Master user

Fine-grained access control needs a master user. Use an IAM role or user with `MasterUserARN`. For a user with a password, take the password from a [credential](../../core/secrets.md):

```ts [infra/search.ts]
import { OpenSearchDomain } from "@notation/aws/resources/opensearch";
import { sources } from "@notation/std/resources";

const password = new sources.Env("search-password", {
  config: { key: "SEARCH_PASSWORD", version: "1" },
});

export const shop = new OpenSearchDomain("search:shop", {
  config: {
    DomainName: "shop",
    EngineVersion: "OpenSearch_2.19",
    EncryptionAtRestOptions: { Enabled: true },
    NodeToNodeEncryptionOptions: { Enabled: true },
    DomainEndpointOptions: { EnforceHTTPS: true },
    AdvancedSecurityOptions: {
      Enabled: true,
      InternalUserDatabaseEnabled: true,
    },
    MasterUserName: "admin",
    MasterUserPassword: password.credentials.value,
  },
});
```

Deploy refuses a password as plain text. The state has only a [hash](../../core/state.md#secret-values) of `MasterUserName`, and plans hide it. A new user name needs a new password too.

AWS never returns the master user, nor the `MasterUserName` and `MasterBackendRole` of `SAMLOptions`. So deploy can't see a change that was made outside your code.

### Update a domain

Deploy sends all changed settings in one update, then upgrades the version, then changes the tags. It waits for each. If new settings need the new version, deploy the version first. A change can take more than an hour. Deploy stops waiting after about an hour, and AWS goes on. Deploy again to wait for the rest.

If AWS reports that a change failed, deploy stops with the reason. The next deploy tries again.

Deploy refuses these changes:

- **A change that needs a new domain.** These are another `DomainName`, `EngineMode` or KMS key, turning off encryption or fine-grained access control, moving the domain into or out of a VPC, and `"dualstack"` back to `"ipv4"`.
- **An older `EngineVersion`.** If someone upgraded the domain in AWS, set the version to the new one.
- **Turning off something that holds data.** These are `WarmEnabled`, `ColdStorageOptions`, `S3VectorsEngine` and `CatalogOptions`. Move the data, turn it off in AWS, then change your code.
- **The removal of a setting.** AWS doesn't say what happens to it, so set the value that you want instead. You can remove a setting that is off, such as `CognitoOptions` with `Enabled: false`.

**Deploy checks only the settings that your code has.** AWS doesn't document whether it keeps the members that an update leaves out. So deploy reads the other members of a setting that it changes, such as the default security group, and sends them too. It can't do that for the members that AWS never returns.

If AWS returns the SAML metadata in another form than your code has, plan shows a change on every deploy. Copy the form that AWS returns.

### What is left out

- **`AnonymousAuthEnabled`** – To add fine-grained access control to a domain with clients, turn it on in AWS with a migration period. Then add `AdvancedSecurityOptions` to your code. Deploy keeps a period that runs.
- **`AutomatedSnapshotPauseOptions`** – A pause is temporary, and AWS can't restore to a time within it.
- **`RollbackOnDisable`** – Turn off Auto-Tune in AWS to choose what happens to its changes.
- **Cloned blue/green upgrades** – They need decisions while they run. Start them in AWS, then set `EngineVersion`.

### Before you deploy

- A domain in a VPC needs the service-linked role of OpenSearch Service in your account.
- `LogPublishingOptions` needs a resource policy in CloudWatch Logs that lets OpenSearch Service write to the log group.
- The certificate of a `CustomEndpoint` must be issued. Add the DNS record for the name yourself.

## VPC endpoint

`OpenSearchVpcEndpoint` is **Untested**. It gives clients in another VPC private access to a domain that is itself in a VPC:

```ts [infra/access.ts]
import { OpenSearchVpcEndpoint } from "@notation/aws/resources/opensearch";
import { shop } from "./search";

export const access = new OpenSearchVpcEndpoint("search:access", {
  config: {
    DomainArn: shop.outputRef("Arn"),
    VpcOptions: {
      SubnetIds: ["subnet-0a1b2c3d4e5f60002"],
      SecurityGroupIds: ["sg-0a1b2c3d4e5f60002"],
    },
  },
});
```

The outputs are `VpcEndpointId` and `Endpoint`, the host name to connect to with HTTPS. `DomainArn` can't change, and its domain must be in the same Region. If it is in another account, its owner must allow your account first.

Deploy changes the subnets and security groups in place. It refuses to remove `SecurityGroupIds` once it is set. Without it, AWS chooses a security group, and deploy doesn't check it.

**Clients lose their access when you destroy the endpoint.** If AWS can't create an endpoint, deploy stops. Delete that endpoint in AWS, then deploy again.

## Package association

`OpenSearchPackageAssociation` is **Untested**. A package is a dictionary or a plugin. Upload it in AWS, then put it on a domain:

```ts [infra/packages.ts]
import { OpenSearchPackageAssociation } from "@notation/aws/resources/opensearch";
import { shop } from "./search";

export const synonyms = new OpenSearchPackageAssociation("search:synonyms", {
  config: {
    DomainName: shop.outputRef("DomainName"),
    PackageID: "F123456789",
    PackageVersion: "v1",
  },
});
```

The output `ReferencePath` is the path for the settings of your index, such as `synonyms_path`. `DomainName` and `PackageID` can't change.

To deploy a new version, import it into the package in AWS, and change `PackageVersion`. **AWS always deploys the newest version.** Deploy fails if that isn't the one in your code, but the domain then has the newest one. A change of `PrerequisitePackageIDList` or `AssociationConfiguration` also deploys the newest version. Without `PackageVersion`, deploy doesn't check the version.

**An index can need the package.** Remove the package from the settings of your indexes before you destroy the association.

Deploy refuses a package that the domain already has. AWS can't check this in the same call, so deploy takes over an association that someone else makes at the same moment.

## Inbound connection

A connection lets one domain search another. The owner of the source domain requests it, and gets an ID. The owner of the destination domain accepts it with that ID:

```ts [infra/search.ts]
import { OpenSearchInboundConnection } from "@notation/aws/resources/opensearch";

export const partner = new OpenSearchInboundConnection("search:partner", {
  config: { ConnectionId: "ocs-0a1b2c3d4e5f6a7b8" },
});
```

**Deploy accepts the request without checking who made it.** Look at the source domain and its account in AWS before you add the ID to your code.

Deploy counts a request that is still pending as a resource that doesn't exist yet. It refuses a connection that was already accepted. If someone else accepts the request just before deploy does, deploy can take the connection over. Then deploy waits until the connection is active.

**A destroy deletes the connection for both domains.** The source must then send a new request, which has a new ID. `ConnectionId` is fixed, so declare the new connection with another ID in your code too.

Deploy needs the permissions `es:AcceptInboundConnection`, `es:DescribeInboundConnections` and `es:DeleteInboundConnection`.

## Application

An application is a web interface in which people search the data of one or more domains:

```ts [infra/search.ts]
import { OpenSearchApplication } from "@notation/aws/resources/opensearch";

export const search = new OpenSearchApplication("search:app", {
  config: {
    ApplicationName: "shop-search",
    DataSources: [
      { dataSourceArn: "arn:aws:es:eu-west-1:123456789012:domain/shop" },
    ],
  },
});
```

`AppConfigs` names the administrators, and `IamIdentityCenterOptions` lets people sign in with IAM Identity Center. Deploy can change both and `DataSources`, but refuses to remove them. `ApplicationName` and `KmsKeyArn` can't change. Deploy fails if the name is in use, and waits until the application is ready. The output `Endpoint` is its address.

**Destroy deletes the workspaces and dashboards in the application.** The domains keep their data.

## Ingestion stream

An ingestion stream reads new JSON files from S3 into an index:

```ts [infra/search.ts]
import { OpenSearchIngestionStream } from "@notation/aws/resources/opensearch";

export const products = new OpenSearchIngestionStream("search:products", {
  config: {
    DomainName: "shop",
    IngestionStreamName: "products",
    IndexName: "products",
    Source: {
      S3: {
        SqsArn: "arn:aws:sqs:eu-west-1:123456789012:products",
        Buckets: [{ Bucket: "shop-products" }],
      },
    },
    RoleArn: "arn:aws:iam::123456789012:role/shop-ingestion",
  },
});
```

The bucket must send its event notifications to the SQS queue. The role needs access to the bucket and the queue, and to the index in the domain. Deploy waits until the stream is active, but doesn't check whether it loads your files.

**Only `TagList` can change.** To change anything else, declare another stream with a new ID and name. The documents stay in the index after a destroy.

If a deploy stops while it creates a domain, a package association, an application or a stream, look for it in AWS before you deploy again, and delete it if it is yours.

## Permissions

Deploy needs these permissions of `es`. Domains, applications and streams also need `ListTags`, `AddTags` and `RemoveTags`:

| Resource            | Permissions                                                                                                                                                                                   |
| :------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain              | `CreateDomain`, `DescribeDomain`, `DescribeDomainChangeProgress`, `UpdateDomainConfig`, `UpgradeDomain`, `GetUpgradeStatus`, `DeleteDomain`, and `DescribeDomainConfig` for `AutoTuneOptions` |
| VPC endpoint        | `CreateVpcEndpoint`, `DescribeVpcEndpoints`, `UpdateVpcEndpoint`, `DeleteVpcEndpoint`, and the permissions of EC2 for VPC endpoints                                                           |
| Package association | `AssociatePackage`, `ListPackagesForDomain`, `DissociatePackage`, and `iam:PassRole` for a key store role                                                                                     |
| Application         | `CreateApplication`, `GetApplication`, `UpdateApplication`, `DeleteApplication`                                                                                                               |
| Ingestion stream    | `CreateIngestionStream`, `GetIngestionStream`, `DeleteIngestionStream`, and `iam:PassRole` for the role                                                                                       |
