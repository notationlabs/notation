---
"@notation/aws": minor
---

Add 7 AWS resources:

- `transfer`: `TransferFamilyServer` and `TransferFamilyAccess`
- `mq`: `MQBroker`
- `auto-scaling`: `AutoScalingWarmPool` and `AutoScalingInstanceAttachment`
- `batch`: `BatchSchedulingPolicy`
- `eventBridge`: `EventBridgeConnection`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. Host keys, passwords of brokers and the secrets of a connection take only credentials. They have no Blood version.
