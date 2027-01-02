---
"@notation/aws": minor
---

Add EventBridge pipes, CloudFront functions and Firehose delivery streams. None has a Blood version.

- `CloudFrontFunction` publishes the function after each change. Import it from `@notation/aws/resources/cloudfront`.
- `EventBridgePipesPipe` connects a queue, a stream or a broker to a target. Deploy refuses to replace it. Import it from `@notation/aws/resources/pipes`.
- `AmazonDataFirehoseDeliveryStream` is **Untested**. It takes passwords and keys only from Secrets Manager. Import it from `@notation/aws/resources/firehose`.
