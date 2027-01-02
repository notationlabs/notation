# Amazon OpenSearch Ingestion

Amazon OpenSearch Ingestion runs pipelines that collect data and send it to OpenSearch. Notation manages the endpoints that connect a VPC to a pipeline. Create the pipeline with another tool, because its configuration can contain passwords that Notation can't protect yet.

> **This resource is Untested.** It only follows AWS's documentation, and no test of Notation runs it against AWS. Try it on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                        | Manages                                   | Status       |
| :------------------------------------------- | :---------------------------------------- | :----------- |
| [`OSISPipelineEndpoint`](#pipeline-endpoint) | A private endpoint of a pipeline in a VPC | **Untested** |

OpenSearch Ingestion is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-osis")
```

Import the class from the path of the service, `@notation/aws/resources/osis`.

## Pipeline endpoint

```ts [infra/ingestion.ts]
import { OSISPipelineEndpoint } from "@notation/aws/resources/osis";

export const logs = new OSISPipelineEndpoint("logs", {
  config: {
    PipelineArn: "arn:aws:osis:eu-west-1:123456789012:pipeline/logs",
    VpcOptions: {
      SubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
      SecurityGroupIds: ["sg-0123456789abcdef0"],
    },
  },
});
```

All of these parameters are required, and none can change. Deploy refuses a change, and can't see one that was made outside your code.

Deploy in the account of the VPC and in the region of the pipeline. If the pipeline is in another account, its owner must first allow yours in a resource policy. The VPC needs DNS support and DNS hostnames, and the security group must allow port 443.

Deploy waits until the endpoint is active. The outputs are `EndpointId` and `IngestEndpointUrl`, to which clients send data. Destroying the endpoint cuts off these clients, and keeps the pipeline.

Deploy can't see that the owner of the pipeline revoked the connection. Destroy the endpoint to clean it up.

Deploy needs the permissions `CreatePipelineEndpoint`, `ListPipelineEndpoints` and `DeletePipelineEndpoint` of `osis`. The first endpoint in an account also needs `iam:CreateServiceLinkedRole`.
