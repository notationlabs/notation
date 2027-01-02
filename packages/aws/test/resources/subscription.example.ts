import { Topic } from "src/resources/sns";
import { Queue } from "src/resources/sqs";

// Nobody publishes to the topic, so the queues need no policy for SNS.
export function example(_prefix: string) {
  const topic = new Topic("topic");
  const queue = new Queue("queue");
  const failed = new Queue("failed");
  const subscription = {
    TopicArn: topic.outputRef("TopicArn"),
    Protocol: "sqs" as const,
    Endpoint: queue.outputRef("QueueArn"),
  };
  return {
    dependencies: { topic, queue, failed },
    config: {
      ...subscription,
      RawMessageDelivery: true,
      FilterPolicyScope: "MessageBody" as const,
      // SNS rewrites the numbers, such as 1e-7 as 1.0E-7.
      FilterPolicy: {
        order: { total: [{ numeric: [">=", 1e-7, "<", 1_000_000.5] }] },
        kind: ["created", null],
      },
      RedrivePolicy: { deadLetterTargetArn: failed.outputRef("QueueArn") },
    },
    // Without the other params, which go back to their defaults. The rule is no
    // longer nested, so its scope changes with it.
    changed: { ...subscription, FilterPolicy: { kind: ["shipped"] } },
    drift: {
      ...subscription,
      RawMessageDelivery: true,
      FilterPolicyScope: "MessageBody" as const,
      FilterPolicy: { order: { kind: ["drifted"] } },
      RedrivePolicy: { deadLetterTargetArn: failed.outputRef("QueueArn") },
    },
  };
}
