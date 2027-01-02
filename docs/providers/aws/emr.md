# Amazon EMR

EMR runs Spark and other tools for big data. An EMR Studio is a website where your team writes notebooks and runs them on EMR.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                  | Manages                 | Status       |
| :--------------------- | :---------------------- | :----------- |
| [`EMRStudio`](#studio) | A website for notebooks | **Untested** |

EMR is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-emr")
```

Import the class from the path of the service, `@notation/aws/resources/emr`.

Notation doesn't manage EMR clusters, or the users and groups of a studio. For EMR on EKS, use [`emr-containers`](./emr-containers.md).

## Studio

```ts [infra/studio.ts]
import { EMRStudio } from "@notation/aws/resources/emr";

export const studio = new EMRStudio("studio", {
  config: {
    Name: "shop-studio",
    AuthMode: "IAM",
    VpcId: "vpc-0a1b2c3d4e5f60718",
    SubnetIds: ["subnet-0a1b2c3d4e5f60718"],
    ServiceRole: "arn:aws:iam::123456789012:role/emr-studio",
    WorkspaceSecurityGroupId: "sg-0a1b2c3d4e5f60718",
    EngineSecurityGroupId: "sg-1b2c3d4e5f6071829",
    DefaultS3Location: "s3://shop-notebooks/studio",
  },
});
```

The output `Url` is the address of the studio. Create the bucket first.

| Parameter                                                                   | Description                                                                                  |
| :-------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- |
| `Name`, `DefaultS3Location`                                                 | Required. Can change                                                                         |
| `SubnetIds`                                                                 | Required. You can add subnets of the same VPC. AWS asks for all earlier subnets in an update |
| `AuthMode`                                                                  | Required. `"IAM"` or `"SSO"`, which is IAM Identity Center. Can't change                     |
| `VpcId`, `ServiceRole`, `WorkspaceSecurityGroupId`, `EngineSecurityGroupId` | Required. Can't change                                                                       |
| `UserRole`                                                                  | The role of the users, only with `"SSO"`. Can't change                                       |
| `Description`, `EncryptionKeyArn`                                           | Can change. Deploy refuses to remove them, because AWS doesn't document how                  |
| `IdpAuthUrl`, `IdpRelayStateParameterName`                                  | The sign-in page of your identity provider. Can't change with Notation                       |
| `TrustedIdentityPropagationEnabled`, `IdcUserAssignment`, `IdcInstanceArn`  | Settings for IAM Identity Center. Can't change                                               |
| `Tags`                                                                      | An object, such as `{ team: "data" }`. Deploy removes a tag that isn't in your code          |

**Destroying a studio deletes its assignments of users and groups.** The workspaces and their files in S3 stay.

If someone deletes the studio in AWS, deploy can fail instead of creating it again, because AWS doesn't document the error for a missing studio.

## Permissions

Deploy needs the permissions `CreateStudio`, `DescribeStudio`, `UpdateStudio`, `DeleteStudio`, `AddTags` and `RemoveTags` of `elasticmapreduce`, and `iam:PassRole` for the roles.
