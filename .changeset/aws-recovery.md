---
"@notation/aws": patch
---

If SQS cannot confirm a queue, check the queue name, AWS region and `sqs:GetQueueUrl` permission. A successful lookup without a queue URL now stops the operation.

Notation retries API Gateway conflicts caused by concurrent edits. After an interrupted route or authorizer create, a missing API means the child is gone. A missing continuation page stops the lookup.
