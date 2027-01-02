# S3 access points and Access Grants

An access point is another endpoint for a [bucket](./s3.md), with its own network rules and policy. A Multi-Region Access Point is one endpoint for buckets in several regions. S3 Access Grants give people and roles access to a part of a bucket without a policy for each. All of them belong to the S3 Control API.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`S3ControlAccessPoint`](#access-point) | An endpoint for a bucket | **Untested** |
| [`S3ControlAccessPointPolicy`](#access-point-policy) | Who can use an access point, and for what | **Untested** |
| [`S3ControlMultiRegionAccessPoint`](#multi-region-access-point) | One endpoint for buckets in several regions | **Untested** |
| [`S3ControlObjectLambdaAccessPoint`](#object-lambda-access-point) | An endpoint that changes objects with a Lambda function | **Untested** |
| [`S3ControlAccessGrantsInstance`](#access-grants) | The container for the locations and grants of a region | **Untested** |
| [`S3ControlAccessGrantsLocation`](#access-grants) | A bucket or prefix that grants can cover | **Untested** |
| [`S3ControlAccessGrant`](#access-grants) | Access of one person, group or role to a location | **Untested** |

S3 Control is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-s3-control")
```

Import the classes from the path of the service, `@notation/aws/resources/s3-control`. Set `AccountId` to the ID of the account that you deploy to. Notation only manages the tags of the Access Grants instance.

## Access point

This access point only takes requests from one VPC:

```ts [infra/access.ts]
import { S3ControlAccessPoint } from "@notation/aws/resources/s3-control";

const AccountId = "123456789012";

export const reports = new S3ControlAccessPoint("access:reports", {
  config: {
    AccountId,
    Name: "reports",
    Bucket: "shop-reports",
    VpcConfiguration: { VpcId: "vpc-0a1b2c3d4e5f60718" },
  },
});
```

The outputs are `AccessPointArn` and `Alias`. Applications can use either one in place of a bucket name.

No field can change after the create. If you don't set `PublicAccessBlockConfiguration`, S3 chooses the settings. `Scope` works only for directory buckets.

**Applications that use the access point lose access when you destroy it.** The bucket and its objects stay. To replace or delete the bucket, destroy its access points first.

## Access point policy

The policy of an access point says who can use it, and for what. This one lets a role read the reports:

```ts [infra/access.ts]
import { S3ControlAccessPointPolicy } from "@notation/aws/resources/s3-control";

export const reportsPolicy = new S3ControlAccessPointPolicy(
  "access:reports-policy",
  {
    config: {
      AccountId,
      Name: reports.outputRef("Name"),
      Policy: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { AWS: "arn:aws:iam::123456789012:role/analysts" },
            Action: "s3:GetObject",
            Resource:
              "arn:aws:s3:eu-west-1:123456789012:accesspoint/reports/object/*",
          },
        ],
      },
    },
  },
);
```

**The bucket must allow the access too.** Its policy can allow the same requests itself, or leave the decision to the access points of your account.

An access point has one policy. Deploy fails if it already has one, and never takes over a policy that it didn't create. After that, deploy sets your policy back if someone changes it. S3 returns a policy in another form, such as with the ARN of an account in place of its ID. Deploy doesn't count that as a change.

After a delete, nobody has access through the policy any more.

## Multi-Region Access Point

A Multi-Region Access Point is one global address for buckets in several regions. S3 sends each request to the nearest bucket:

```ts [infra/global.ts]
import { S3ControlMultiRegionAccessPoint } from "@notation/aws/resources/s3-control";

export const assets = new S3ControlMultiRegionAccessPoint("global:assets", {
  config: {
    AccountId: "123456789012",
    Name: "shop-assets",
    Regions: [{ Bucket: "shop-assets-eu" }, { Bucket: "shop-assets-us" }],
    Routes: [
      { Bucket: "shop-assets-eu", TrafficDialPercentage: 100 },
      { Bucket: "shop-assets-us", TrafficDialPercentage: 0 }, // <- gets no requests
    ],
  },
});
```

The outputs are `Alias`, a name that AWS makes up, and `Arn`, which your app uses in place of a bucket name. S3 doesn't copy objects between the buckets. Set up replication if each one needs all objects.

**A create or delete can take S3 many minutes, and deploy waits for it.** If a create takes more than about 40 minutes, or a delete more than about an hour, deploy fails. Deploy again later to go on.

- **Buckets** – `Regions` can't change. Each bucket is in another region, and there can be up to 17. To use other buckets, declare another access point.
- **Routes** – `TrafficDialPercentage` is 100 or 0, and at least one bucket needs 100. Deploy changes only the buckets in `Routes`, and a change takes up to two minutes. Deploy refuses to remove a bucket from `Routes`, because S3 would keep its last value.
- **Policy** – `Policy` works like the [policy of an access point](#access-point-policy), and each bucket must allow the access too. The ARN in its `Resource` contains the alias, which only exists after the create. So deploy the access point first, and then add `Policy` with the alias from its `Arn`. Deploy refuses to remove the policy, because AWS has no call for it. Set one with the access that you want to keep.
- **Public access** – If you don't set `PublicAccessBlock`, S3 chooses the settings. They can't change either.

**AWS never gives out a deleted alias again.** If you delete the access point, all apps that use the alias lose access, and a new access point gets another alias. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first. The buckets and their objects stay.

Deploy fails if the account has a Multi-Region Access Point with the name. If a deploy stops while S3 creates one, the next deploy refuses the name too. Delete the access point in S3 only if that deploy made it.

Notation sends the requests to `us-west-2`, where AWS takes them for every region. The resource only works in the standard regions, and not in GovCloud or China.

## Object Lambda access point

An Object Lambda access point sends each object through a Lambda function before the application gets it:

```ts [infra/access.ts]
import { S3ControlObjectLambdaAccessPoint } from "@notation/aws/resources/s3-control";

export const redacted = new S3ControlObjectLambdaAccessPoint(
  "access:redacted",
  {
    config: {
      AccountId,
      Name: "reports-redacted",
      Configuration: {
        SupportingAccessPoint: reports
          .outputRef("AccessPointArn")
          .map((arn) => arn!),
        TransformationConfigurations: [
          {
            Actions: ["GetObject"],
            ContentTransformation: {
              AwsLambda: {
                FunctionArn:
                  "arn:aws:lambda:eu-west-1:123456789012:function:redact",
              },
            },
          },
        ],
      },
    },
  },
);
```

AWS only offers Object Lambda to accounts that already used it on November 7, 2025, and to some partners.

`Configuration` can change, but `Name` can't. Deploy refuses `FunctionPayload`, because it can hold any text, also a secret, and Notation would store it in its state. An update removes a payload that someone set outside Notation.

## Access Grants

An account has one Access Grants instance in each region. It holds the locations, which are buckets or prefixes, and the grants for them. This creates the instance, registers a location, and grants access to a part of it:

```ts [infra/access.ts]
import {
  S3ControlAccessGrant,
  S3ControlAccessGrantsInstance,
  S3ControlAccessGrantsLocation,
} from "@notation/aws/resources/s3-control";

export const grants = new S3ControlAccessGrantsInstance("access:grants", {
  config: { AccountId, Tags: { team: "shop" } },
});

export const reportsLocation = new S3ControlAccessGrantsLocation(
  "access:reports-location",
  {
    config: {
      AccountId: grants.outputRef("AccountId"), // <- waits for the instance
      LocationScope: "s3://shop-reports/",
      IAMRoleArn: "arn:aws:iam::123456789012:role/access-grants",
    },
  },
);

export const analysts = new S3ControlAccessGrant("access:analysts", {
  config: {
    AccountId: grants.outputRef("AccountId"),
    AccessGrantsLocationId: reportsLocation.outputRef("AccessGrantsLocationId"),
    AccessGrantsLocationConfiguration: { S3SubPrefix: "2027/*" },
    Grantee: {
      GranteeType: "IAM",
      GranteeIdentifier: "arn:aws:iam::123456789012:role/analysts",
    },
    Permission: "READ",
  },
});
```

**Take `AccountId` from the instance in each location and grant.** Otherwise deploy doesn't know that they belong together, and can create or delete them in the wrong order. If someone else manages the instance of the account, don't declare one, and write the ID of the account instead.

The role in `IAMRoleArn` must have access to the location, and let S3 Access Grants assume it. Only this role can change. To change a grant, declare another one and remove the old one.

Deploy fails if the location is already registered, or if the same grant already exists. S3 refuses to delete a location that still has grants, also if someone added them outside Notation.

### Access Grants instance

Deploy fails if the account already has an instance in the region, because other teams can use it.

To grant access to users and groups of IAM Identity Center, set `IdentityCenterArn` to the ARN of its instance. Deploy can set, change and remove it. AWS can't change the link in one step, so deploy removes the old one first. AWS doesn't say what that does to the grants of users and groups, so deploy refuses it while there are any. If someone links an Identity Center instance outside Notation and your code has none, an update keeps the link.

Deploy refuses to delete the instance while it has a location, also one from outside Notation. **The delete removes the link to IAM Identity Center and the resource policy of the instance**, which Notation doesn't manage. Deploy and destroy ask you to approve that first.

`Tags` are all tags of the instance, and deploy removes other ones. The outputs are `AccessGrantsInstanceArn` and `AccessGrantsInstanceId`.

## Permissions

| Class | Permissions of `s3` |
| :--- | :--- |
| `S3ControlAccessPoint` | `CreateAccessPoint`, `GetAccessPoint` and `DeleteAccessPoint` |
| `S3ControlAccessPointPolicy` | `GetAccessPointPolicy`, `PutAccessPointPolicy` and `DeleteAccessPointPolicy` |
| `S3ControlMultiRegionAccessPoint` | `CreateMultiRegionAccessPoint`, `GetMultiRegionAccessPoint`, `DescribeMultiRegionAccessPointOperation` and `DeleteMultiRegionAccessPoint`. `GetMultiRegionAccessPointPolicy` and `PutMultiRegionAccessPointPolicy` for `Policy`, and `GetMultiRegionAccessPointRoutes` and `SubmitMultiRegionAccessPointRoutes` for `Routes` |
| `S3ControlObjectLambdaAccessPoint` | `CreateAccessPointForObjectLambda`, `GetAccessPointForObjectLambda`, `GetAccessPointConfigurationForObjectLambda`, `PutAccessPointConfigurationForObjectLambda` and `DeleteAccessPointForObjectLambda` |
| `S3ControlAccessGrantsInstance` | `CreateAccessGrantsInstance`, `GetAccessGrantsInstance`, `ListAccessGrantsLocations`, `DeleteAccessGrantsInstance`, `ListTagsForResource`, `TagResource` and `UntagResource`. `IdentityCenterArn` also needs `AssociateAccessGrantsIdentityCenter`, `DissociateAccessGrantsIdentityCenter` and `ListAccessGrants`, and of `sso` `DescribeInstance`, `CreateApplication`, `PutApplicationAuthenticationMethod`, `PutApplicationGrant` and `DeleteApplication` |
| `S3ControlAccessGrantsLocation` | `CreateAccessGrantsLocation`, `GetAccessGrantsLocation`, `UpdateAccessGrantsLocation` and `DeleteAccessGrantsLocation`. Also `iam:PassRole` on the role |
| `S3ControlAccessGrant` | `CreateAccessGrant`, `GetAccessGrant` and `DeleteAccessGrant`. A grant for IAM Identity Center can also need `sso:DescribeApplication`, `sso:DescribeInstance` and `identitystore:DescribeUser` |
