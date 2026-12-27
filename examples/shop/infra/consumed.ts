import { eventSourceMapping, type SqsTarget } from "@notation/aws/lambda";
import { queue, type QueueConfig } from "@notation/aws/sqs";

type Schema = QueueConfig["schema"];

/**
 * Declares a queue whose messages go to `target`. A message that fails 3 times
 * moves to a queue of its own, such as `orders-failed`.
 */
export function consumed<S extends Schema>(
  config: QueueConfig<S>,
  target: SqsTarget<S>,
) {
  const failed = queue({
    id: `${config.id}-failed`,
    fifo: config.fifo,
    schema: config.schema,
  });
  const source = queue({
    ...config,
    deadLetterQueue: { queue: failed, maxReceiveCount: 3 },
  });
  eventSourceMapping({ source, target, reportBatchItemFailures: true });
  return source;
}
