# AWS Lambda Web Functions

A web function is a web server that Lambda runs and scales. It has revisions, which hold the code, and endpoints, which give it a domain name and send traffic to the revisions. For functions that handle events, see [AWS Lambda](./lambda.md).

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`LambdaWebFunction`](#function) | A web function | **Untested** |
| [`LambdaWebFunctionRevision`](#revision) | The code and settings of one version | **Untested** |
| [`LambdaWebFunctionEndpoint`](#endpoint) | A domain name and its traffic | **Untested** |

Lambda Web Functions are an [optional service](./overview.md#optional-services), so install the package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-lambda-web")
```

Import the classes from `@notation/aws/resources/lambda-web`.

**Notation doesn't support environment variables of web functions**, and refuses `environmentVariables`. They often contain secrets, which would be in the state. Let the function read its secrets from AWS Secrets Manager instead.

## Function

```ts [infra/web.ts]
import { LambdaWebFunction } from "@notation/aws/resources/lambda-web";

export const shop = new LambdaWebFunction("web:shop", {
  config: { FunctionName: "shop", Tags: { team: "shop" } },
});
```

Only `Tags` can change. `RevisionConfig` and `EndpointConfig` can create a first revision and endpoint together with the function, but deploy can't change or check them later. Declare revisions and endpoints as resources of their own instead. The output `FunctionArn` is the ARN of the function.

**Deleting the function deletes all its revisions and endpoints**, also those that Notation didn't create. The domain names of the endpoints stop working.

## Revision

A revision takes its code from an object in S3:

```ts [infra/web.ts]
import { LambdaWebFunctionRevision } from "@notation/aws/resources/lambda-web";

export const v1 = new LambdaWebFunctionRevision("web:shop:v1", {
  config: {
    FunctionName: shop.outputRef("FunctionName"),
    Description: "First version",
    BuildConfig: {
      codeConfig: { s3Object: { bucket: "shop-code", key: "shop-1.zip" } },
      runtimeConfig: { runtime: "nodejs24.x" }, // <- a runtime that web functions support
    },
    ServiceConfig: {
      executionRoleArn: "arn:aws:iam::123456789012:role/shop-web",
      timeoutSeconds: 30,
    },
  },
});
```

`ServiceConfig` can also have `maxConcurrencyPerEnvironment`, `egressNetworkConnectorArn` and `telemetryConfig`. `KmsKeyArn` is the key that encrypts the code.

- **Nothing can change after the create.** For new code, declare another revision with a new ID, and point the endpoint to it.
- The bucket policy must let Lambda read the object. Keep the object in S3, because a revision can fail for good without it.
- Lambda keeps about 50 revisions, and removes the oldest ones that get no traffic. If that revision is still in your code, the next deploy creates it again, so remove old revisions from your code.
- Before you destroy a revision, remove it from the traffic of every endpoint.

If a deploy is interrupted while it creates a revision, the next deploy can't find it and creates another. Delete the first one in Lambda.

## Endpoint

```ts [infra/web.ts]
import { LambdaWebFunctionEndpoint } from "@notation/aws/resources/lambda-web";

export const live = new LambdaWebFunctionEndpoint("web:shop:live", {
  config: {
    FunctionName: shop.outputRef("FunctionName"),
    EndpointName: "live",
    EndpointType: "HomeRegion",
    AuthType: "ApplicationManaged",
    RevisionWeights: [{ revisionId: v1.outputRef("RevisionId"), weight: 100 }],
  },
});

export const domain = live.outputRef("DomainName");
```

| Parameter | Description |
| :--- | :--- |
| `FunctionName`, `EndpointName` | Required and fixed |
| `EndpointType` | Required and fixed. `"HomeRegion"`, `"MultiRegion"` or `"PerRegion"` |
| `Regions` | Fixed. The Regions of an endpoint with more than one |
| `AuthType` | Required. With `"ApplicationManaged"`, **anyone can send requests**, and your code checks them. `"IamAuth"` needs signed requests |
| `RevisionWeights` | One or two revisions, each with the percentage of traffic that it gets |
| `AutoDeploymentMode` | `"Disabled"` by default. `"LatestRevision"` sends all traffic to the newest revision |
| `ScalingConfig` | `maxEnvironments`, from 2 to 10,000 |
| `ThrottleConfig` | `rateLimit`, the most requests in a second |
| `Description` | You can change it, but not remove it |

Set either `RevisionWeights` or `AutoDeploymentMode: "LatestRevision"`. If you remove the weights and keep the mode `"Disabled"`, the traffic stays as it was.

**Deleting the endpoint deletes its domain name.** A new endpoint gets another one. The outputs are `DomainName` and `EndpointArn`.

## Permissions

Deploy needs these actions of `lambda`:

| Resource | Actions |
| :--- | :--- |
| Function | `CreateWebFunction`, `GetWebFunction`, `DeleteWebFunction`, `ListTags`, `TagResource`, `UntagResource` |
| Revision | `CreateWebFunctionRevision`, `GetWebFunctionRevision`, `DeleteWebFunctionRevision` |
| Endpoint | `CreateWebFunctionEndpoint`, `GetWebFunctionEndpoint`, `UpdateWebFunctionEndpoint`, `DeleteWebFunctionEndpoint` |

To create a revision, deploy also needs `iam:PassRole` for the role, and `s3:GetObject` and `s3:GetObjectVersion` on the code. A revision with a network connector needs `lambda:PassNetworkConnector`.
