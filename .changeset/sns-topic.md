---
"@notation/aws": minor
"@notation/reconciler": patch
---

Add `sns.Topic` to `@notation/aws/resources`, which manages a standard or FIFO Amazon SNS topic. Deploy generates the topic's name, changes the topic in place and outputs its `TopicArn`. It refuses a topic that already exists, and asks before it deletes a topic with its subscriptions. The deploying identity needs the `sns` permissions in the AWS SNS docs.
