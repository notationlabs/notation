---
"@notation/aws": minor
---

Mark `CloudFrontKeyGroup`, `CloudFrontResponseHeadersPolicy` and `CloudFrontKeyValueStore` as tested, because their live tests on AWS now pass. Deploy refuses to replace a `CloudFrontKeyValueStore`, also if its `Name` changes, because a new store would lose the key-value pairs. `CloudFrontDistribution` and `CloudFrontContinuousDeploymentPolicy` are still **Untested**.

The tests found these problems, which are fixed:

- Each deploy updated a resource if the config left out a member of an object for which AWS returns a default, such as `AccessControlExposeHeaders` of a `CloudFrontResponseHeadersPolicy` or `EnableAcceptEncodingBrotli` of a `CloudFrontCachePolicy`. Deploy now ignores a default that AWS documents, and still notices any other value. This also fixes resources of Managed Service for Prometheus, API Gateway, App Runner, Customer Profiles, EventBridge, Image Builder, IVS, Kinesis Video Streams, Location, MediaPackage, MediaTailor, Network Security Manager, Timestream and Transfer Family, and the `CloudFrontVpcOrigin`.
- Each deploy could update a `CloudFrontKeyGroup`, `CloudFrontCachePolicy`, `CloudFrontOriginRequestPolicy` or `CloudFrontRealtimeLogConfig`, because CloudFront returns their lists in another order. Deploy now ignores the order.
