import { eventBridge, sqs } from "@notation/aws/resources";
import { queues } from "@notation/cloudflare/resources";

export const mail = new queues.Queue("mail", {
  config: { QueueName: "orders-mail", MessageRetentionPeriod: 3600 },
});
export const shipped = new sqs.Queue("shipped", {
  config: { VisibilityTimeout: 45 },
});
export const bus = new eventBridge.EventBus("bus", { config: {} });
