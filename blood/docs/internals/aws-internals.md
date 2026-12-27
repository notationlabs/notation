# AWS provider

The declaration functions under `blood/packages/notation/aws` produce resource IDs and parameters. The modules under `aws/resources` turn resolved instances into provider requests. For example, a Lambda declaration, the Lambda function resource and the executable that serves invocations belong to three different stages of a deployment.

## Follow an operation

`Cloud.Live` dispatches a native AWS type through `aws/resources.blood`. The selected module gives the engine its `notation.Kind` and implements the operations for an instance. The Lambda resource verifies the archive hash before sending code and waits for pending configuration changes before updating the code.

| Client call | Example | Wire format |
| --- | --- | --- |
| `json_call` | SQS | Named operation and JSON body |
| `rest_call` | Lambda | HTTP method and resource path |
| `form_call` | IAM | Form fields and an XML response |

The client in `aws/client.blood` maps service-specific errors to the faults that the engine understands. Missing resources, definite refusals and unknown write outcomes lead to different [recovery decisions](./recovery.md). A new IAM role can take time to become usable by Lambda, so that provider response can justify another attempt.

## Identity

`aws/credentials.blood` chooses an explicit profile ahead of exported keys. For profile credentials it asks the AWS CLI for process JSON on the first signed call. Concurrent calls share the session. The native client gives curl its signing inputs through the environment. A plan that makes no AWS request need not open a profile.

## Check compatibility

Compare the native kind and request body with the class in `packages/aws/src/resources`. A cloud API can omit defaults or return extra fields. Check the observation after a create and after clearing an optional field. In particular, Lambda returns environment values on reads. [Credential markers](./secrets-engine.md) must survive a no-change plan and an update to an unrelated variable.
