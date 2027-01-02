---
"@notation/aws": minor
---

Add EC2 instances and Auto Scaling groups.

- Import `EC2LaunchTemplate`, `EC2Instance`, `EC2Volume` and `EC2ElasticIp` from `@notation/aws/resources/ec2`.
- Import `AutoScalingGroup` from `@notation/aws/resources/auto-scaling`.

Deploy never takes over an existing launch template or group, never stops an instance, and never makes a volume smaller. `EC2Instance`, `EC2Volume` and `EC2ElasticIp` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the five has a Blood version.
