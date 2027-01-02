---
"@notation/aws": minor
---

Add nine resources for RDS, Route 53 and ECS. All are **Untested**, and none has a Blood version. They only follow AWS's documentation, and deploy refuses to replace them. Import the classes from the path of the service:

- `@notation/aws/resources/rds`: `RDSDBSnapshot`, `RDSDBClusterSnapshot`, `RDSDBProxyTarget` and `RDSDBProxyTargetGroup`
- `@notation/aws/resources/route53`: `AmazonRoute53KeySigningKey`, `AmazonRoute53DNSSEC` and `AmazonRoute53CidrCollection`
- `@notation/aws/resources/ecs`: `ECSCapacityProvider` and `ECSTaskSet`

Deploy and destroy delete a snapshot only if `AllowDeletion` is `true`. They refuse to delete the DNSSEC signing of a zone until you turned it off, and a task set until you scaled it to 0.
