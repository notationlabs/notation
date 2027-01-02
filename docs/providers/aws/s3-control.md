# S3 access points and Access Grants

An access point is another endpoint for a [bucket](./s3.md), with its own network rules. S3 Access Grants give people and roles access to a part of a bucket without a policy for each. Both belong to the S3 Control API.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`S3ControlAccessPoint`](#access-point) | An endpoint for a bucket | **Untested** |
| [`S3ControlObjectLambdaAccessPoint`](#object-lambda-access-point) | An endpoint that changes objects with a Lambda function | **Untested** |
| [`S3ControlAccessGrantsLocation`](#access-grants) | A bucket or prefix that grants can cover | **Untested** |
| [`S3ControlAccessGrant`](#access-grants) | Access of one person, group or role to a location | **Untested** |

S3 Control is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-s3-control")
```

Import the classes from the path of the service, `@notation/aws/resources/s3-control`. Set `AccountId` to the ID of the account that you deploy to. Notation doesn't manage the tags of these resources.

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

No field can change after the create. If you don't set `PublicAccessBlockConfiguration`, S3 chooses the settings. `Scope` works only for directory buckets. Notation doesn't manage the policy of the access point.

**Applications that use the access point lose access when you destroy it.** The bucket and its objects stay. To replace or delete the bucket, destroy its access points first.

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

An account has one Access Grants instance in each region. Notation has no resource for it, so create it in the S3 console first. Then register a location, and grant access to a part of it:

```ts [infra/access.ts]
import {
  S3ControlAccessGrant,
  S3ControlAccessGrantsLocation,
} from "@notation/aws/resources/s3-control";

export const reportsLocation = new S3ControlAccessGrantsLocation(
  "access:reports-location",
  {
    config: {
      AccountId,
      LocationScope: "s3://shop-reports/",
      IAMRoleArn: "arn:aws:iam::123456789012:role/access-grants",
    },
  },
);

export const analysts = new S3ControlAccessGrant("access:analysts", {
  config: {
    AccountId,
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

The role in `IAMRoleArn` must have access to the location, and let S3 Access Grants assume it. Only this role can change. To change a grant, declare another one and remove the old one.

Deploy fails if the location is already registered, or if the same grant already exists. S3 refuses to delete a location that still has grants, also if someone added them outside Notation.

## Permissions

| Class | Permissions of `s3` |
| :--- | :--- |
| `S3ControlAccessPoint` | `CreateAccessPoint`, `GetAccessPoint` and `DeleteAccessPoint` |
| `S3ControlObjectLambdaAccessPoint` | `CreateAccessPointForObjectLambda`, `GetAccessPointForObjectLambda`, `GetAccessPointConfigurationForObjectLambda`, `PutAccessPointConfigurationForObjectLambda` and `DeleteAccessPointForObjectLambda` |
| `S3ControlAccessGrantsLocation` | `CreateAccessGrantsLocation`, `GetAccessGrantsLocation`, `UpdateAccessGrantsLocation` and `DeleteAccessGrantsLocation`. Also `iam:PassRole` on the role |
| `S3ControlAccessGrant` | `CreateAccessGrant`, `GetAccessGrant` and `DeleteAccessGrant`. A grant for IAM Identity Center can also need `sso:DescribeApplication`, `sso:DescribeInstance` and `identitystore:DescribeUser` |
