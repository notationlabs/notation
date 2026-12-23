import { $lambda, sqs, type LambdaHandler } from "@notation/aws/lambda";
import { Order } from "shared/schema";

export const ship = $lambda({
  id: "ship",
  timeout: 30,
  memory: 256,
  event: () => sqs.schema(Order),
});

export const handler: LambdaHandler<typeof ship> = async (event) => {
  const batchItemFailures: { itemIdentifier: string }[] = [];
  for (const record of event.Records) {
    try {
      const { body: order } = await ship.decode(record);
      if (order.item === "piano") throw new Error("TooHeavy");
      console.log("shipping", order.item);
    } catch (error) {
      console.error(error);
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};
