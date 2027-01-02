# AWS Security Agent

AWS Security Agent looks for security problems in designs, code and running apps. Notation manages its web application, the agent spaces for your projects, who can use them, and the settings of code reviews and threat models.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                | Manages                                                  | Status       |
| :------------------------------------------------------------------- | :------------------------------------------------------- | :----------- |
| [`SecurityAgentApplication`](#application)                           | The web application of Security Agent                    | **Untested** |
| [`SecurityAgentMembership`](#membership)                             | Access of a user or a group to an agent space            | **Untested** |
| [`SecurityAgentAgentSpace`](#agent-space)                            | The workspace of a project, and what the agent can reach | **Untested** |
| [`SecurityAgentSecurityRequirementPack`](#security-requirement-pack) | A named set of your own security requirements            | **Untested** |
| [`SecurityAgentCodeReview`](#code-review)                            | What a code review looks at, and how                     | **Untested** |
| [`SecurityAgentThreatModel`](#threat-model)                          | What a threat model looks at, and how                    | **Untested** |

Security Agent is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-securityagent")
```

Import the classes from the path of the service, `@notation/aws/resources/securityagent`.

Notation doesn't manage integrations or artifacts, and it doesn't start any jobs. An integration needs a token or a sign-in code inside an object, where Notation can't protect it.

## Application

```ts [infra/security.ts]
import { SecurityAgentApplication } from "@notation/aws/resources/securityagent";

export const application = new SecurityAgentApplication("security", {
  config: {
    RoleArn: "arn:aws:iam::123456789012:role/security-agent",
  },
});
```

To let people sign in with IAM Identity Center, set `IdcInstanceArn` to an instance in the same Region. It can't change later.

**The application is for the whole account**, so declare it in one app and one stage. Destroying it also deletes its settings, including those for IAM Identity Center. Notation doesn't manage its tags.

## Agent space

An agent space belongs to a project. `AwsResources` names what the agent can use in your account:

```ts [infra/security.ts]
import { SecurityAgentAgentSpace } from "@notation/aws/resources/securityagent";

export const shop = new SecurityAgentAgentSpace("security:shop", {
  config: {
    AgentSpaceName: "shop",
    AwsResources: {
      s3Buckets: ["arn:aws:s3:::shop-code"],
      iamRoles: ["arn:aws:iam::123456789012:role/security-agent"],
    },
    CodeReviewSettings: {
      controlsScanning: true,
      generalPurposeScanning: true,
    },
  },
});
```

**Destroying an agent space deletes its findings, artifacts and everything else in it**, including what you created outside Notation. Export the results that you need first.

Everything except `KmsKeyId` can change, but deploy refuses to remove an optional setting after you set it. Notation doesn't manage the tags.

## Security requirement pack

```ts [infra/security.ts]
import { SecurityAgentSecurityRequirementPack } from "@notation/aws/resources/securityagent";

export const requirements = new SecurityAgentSecurityRequirementPack(
  "security:requirements",
  {
    config: {
      SecurityRequirementPackName: "shop",
      Description: "What every service of the shop must do",
    },
  },
);
```

This manages only the pack. **Add the requirements to it outside Notation.** Destroying the pack deletes them too.

## Membership

A membership gives a user or a group access to an agent space:

```ts [infra/security.ts]
import { SecurityAgentMembership } from "@notation/aws/resources/securityagent";

export const reviewers = new SecurityAgentMembership("security:reviewers", {
  config: {
    ApplicationId: application.outputRef("ApplicationId"),
    AgentSpaceId: shop.outputRef("AgentSpaceId"),
    MembershipId: "reviewers-group-id",
    MemberType: "GROUP",
  },
});
```

AWS can't change a membership. Destroying it removes the access. Deploy refuses a membership that already exists.

## Code review

```ts [infra/security.ts]
import { SecurityAgentCodeReview } from "@notation/aws/resources/securityagent";

export const review = new SecurityAgentCodeReview("security:review", {
  config: {
    AgentSpaceId: shop.outputRef("AgentSpaceId"),
    Title: "Shop API",
    Assets: {
      sourceCode: [{ s3Location: "s3://shop-code/api.zip" }],
    },
    CodeRemediationStrategy: "DISABLED",
    MaxTaskHours: 10,
  },
});
```

**Set `MaxTaskHours`, because AWS bills the hours that a job runs.** Without it, a job has no limit.

## Threat model

```ts [infra/security.ts]
import { SecurityAgentThreatModel } from "@notation/aws/resources/securityagent";

export const threats = new SecurityAgentThreatModel("security:threats", {
  config: {
    AgentSpaceId: shop.outputRef("AgentSpaceId"),
    Title: "Shop checkout",
    ServiceRole: "arn:aws:iam::123456789012:role/security-agent",
    ScopeDocs: [{ s3Location: "s3://shop-docs/checkout.md" }],
  },
});
```

AWS doesn't document what happens to the results of earlier jobs when you delete a code review or a threat model. **Export the results that you need before you destroy one.**

Deploy refuses to remove an optional parameter of a code review or a threat model that was set. Set the value that you want instead.

## Reference

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and doesn't see one that was made outside your code.

### `SecurityAgentApplication`

| Parameter         | Description                                                                                            |
| :---------------- | :----------------------------------------------------------------------------------------------------- |
| `IdcInstanceArn`  | Fixed. The instance of IAM Identity Center for sign-in                                                 |
| `RoleArn`         | The IAM role of the application. Once set, it can't be removed                                         |
| `DefaultKmsKeyId` | The KMS key for agent spaces and integrations that don't name their own. Once set, it can't be removed |

The outputs are `ApplicationId` and `Domain`. Deploy needs the permissions `CreateApplication`, `GetApplication`, `UpdateApplication` and `DeleteApplication` of `securityagent`, and `iam:PassRole` for the role.

### `SecurityAgentAgentSpace`

| Parameter            | Description                                                                                                                |
| :------------------- | :------------------------------------------------------------------------------------------------------------------------- |
| `AgentSpaceName`     | Required                                                                                                                   |
| `Description`        | Once set, it can't be removed                                                                                              |
| `AwsResources`       | ARNs in `vpcs`, `logGroups`, `s3Buckets`, `secretArns`, `lambdaFunctionArns` and `iamRoles`. Once set, it can't be removed |
| `CodeReviewSettings` | Which scans a code review makes. Once set, it can't be removed                                                             |
| `KmsKeyId`           | Fixed. The KMS key that encrypts the data                                                                                  |

The output is `AgentSpaceId`. Deploy needs the permissions `CreateAgentSpace`, `BatchGetAgentSpaces`, `UpdateAgentSpace` and `DeleteAgentSpace` of `securityagent`, and `iam:PassRole` for the roles.

### `SecurityAgentSecurityRequirementPack`

| Parameter                     | Description                                        |
| :---------------------------- | :------------------------------------------------- |
| `SecurityRequirementPackName` | Required                                           |
| `Description`                 | Once set, it can't be removed                      |
| `Status`                      | `"ENABLED"`, which is the default, or `"DISABLED"` |
| `KmsKeyId`                    | Fixed. The KMS key that encrypts the pack          |

The output is `PackId`. Notation doesn't manage the tags. Deploy needs the permissions `CreateSecurityRequirementPack`, `GetSecurityRequirementPack`, `UpdateSecurityRequirementPack` and `DeleteSecurityRequirementPack` of `securityagent`.

### `SecurityAgentMembership`

| Parameter       | Description                                      |
| :-------------- | :----------------------------------------------- |
| `ApplicationId` | Required, fixed                                  |
| `AgentSpaceId`  | Required, fixed                                  |
| `MembershipId`  | Required, fixed                                  |
| `MemberType`    | Required, fixed. `"USER"` or `"GROUP"`           |
| `Config`        | Fixed. For a user, `user.role` can be `"MEMBER"` |

Deploy needs the permissions `CreateMembership`, `ListMemberships` and `DeleteMembership` of `securityagent`.

### `SecurityAgentCodeReview`

| Parameter                 | Description                                                                        |
| :------------------------ | :--------------------------------------------------------------------------------- |
| `AgentSpaceId`            | Required, fixed                                                                    |
| `Title`                   | Required                                                                           |
| `Assets`                  | Required. The `sourceCode` and `documents` in S3, and the `integratedRepositories` |
| `ServiceRole`             | The IAM role that the review uses                                                  |
| `LogConfig`               | The `logGroup` and `logStream` in CloudWatch Logs                                  |
| `CodeRemediationStrategy` | `"AUTOMATIC"` or `"DISABLED"`                                                      |
| `ValidationMode`          | `"SIMULATED"` or `"DISABLED"`                                                      |
| `MaxTaskHours`            | The most hours that AWS can bill for the jobs of this review                       |
| `ReportDestination`       | Where to publish reports, in an integrated document service                        |
| `ReportFilters`           | Which findings go into a report                                                    |

The output is `CodeReviewId`. Deploy needs the permissions `CreateCodeReview`, `BatchGetCodeReviews`, `UpdateCodeReview` and `BatchDeleteCodeReviews` of `securityagent`.

### `SecurityAgentThreatModel`

| Parameter           | Description                                                 |
| :------------------ | :---------------------------------------------------------- |
| `AgentSpaceId`      | Required, fixed                                             |
| `Title`             | Required                                                    |
| `ServiceRole`       | Required. The IAM role that the threat model uses           |
| `Description`       | What the system does                                        |
| `Assets`            | Code and documents, as for a code review                    |
| `ScopeDocs`         | The documents to concentrate on                             |
| `LogConfig`         | The `logGroup` and `logStream` in CloudWatch Logs           |
| `ReportDestination` | Where to publish reports, in an integrated document service |

The output is `ThreatModelId`. Deploy needs the permissions `CreateThreatModel`, `BatchGetThreatModels`, `UpdateThreatModel` and `BatchDeleteThreatModels` of `securityagent`.
