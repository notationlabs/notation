import { $lambda, sqs, type LambdaHandler } from "@notation/aws/lambda";
import { Order } from "shared/schema";

export const ship = $lambda({
  id: "ship",
  timeout: 30,
  memory: 256,
  event: () => sqs.schema(Order),
});

export const handler: LambdaHandler<typeof ship> = async (event) => {
  for (const record of event.Records) {
    const { body: order } = await ship.decode(record);
    console.log("shipping", order.item);
  }
};
