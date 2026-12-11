---
"@notation/aws": minor
---

The Lambda, API Gateway, SQS and IAM resources call AWS through the clients of the `@notation/blueprints-aws-*` packages, and act on each error as the blueprints describe it.

- `LambdaFunction` changes `Tags` in place, where it used to replace the function. It sends an `Architectures` change with the code update, which applies it, and changes `CodeSigningConfigArn` in place. Removing `VpcConfig` from config now removes the function from its VPC, and a function without a VPC no longer reads as drift. A VPC function whose config leaves out `Ipv6AllowedForDualStack` no longer reads as drift, which Lambda's `false` for it made it do. A function that is `Inactive` after being idle now reads as settled, so a deploy over it no longer waits until it gives up. A function whose state is `Failed` fails the read at once, where deploy used to wait for it. The `CodeSigningPolicy` and `SigningConfigArn` params and the `ImageUri` output are removed, as Lambda has no such settings.
- API Gateway `Api`, `Stage` and `LambdaIntegration` remove a setting that config no longer sets. `Api` no longer takes `RouteKey`, which API Gateway refuses without a target. `LambdaIntegration` changes `IntegrationType` and `IntegrationSubtype` in place. A stage's `AccessLogSettings` needs both of its members.
- `LambdaIamRole` changes its trust policy and permissions boundary in place, where it used to replace the role.
- `Queue` refuses a name whose `.fifo` ending doesn't match `FifoQueue`, and `ContentBasedDeduplication` on a standard queue. A queue that the credentials can't access fails the deploy, where it used to be treated as missing.
