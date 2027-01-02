---
"@notation/aws": minor
---

Add 7 AWS resources. None has a Blood version.

- AWS Batch: `BatchComputeEnvironment`, `BatchJobQueue` and `BatchJobDefinition`
- CodeBuild: `CodeBuildProject`
- CodePipeline: `CodePipelinePipeline`, which is **Untested**
- EC2: `EC2VpcEndpoint`, and `EC2FlowLog`, which is **Untested**

The services are optional. Install the package of the service, such as `@notation/blueprints-aws-batch`, and import the classes from its path, such as `@notation/aws/resources/batch`.

These classes refuse settings that can hold a secret, such as the plain environment variables of a job or a build, because the state would store them as text. Their docs say what to use instead.
