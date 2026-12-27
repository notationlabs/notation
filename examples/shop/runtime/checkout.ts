import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { $lambda, apiGateway, type LambdaHandler } from "@notation/aws/lambda";
import { orders } from "infra/shop";
import { Order } from "shared/schema";

const sqs = new SQSClient();

export const checkout = $lambda({
  id: "checkout",
  event: () => apiGateway.schema(Order),
  env: () => ({ orders: orders.url }),
  policy: () => [orders.grant(["SendMessage"])],
});

export const handler: LambdaHandler<typeof checkout> = async (event) => {
  const { body: order } = await checkout.decode(event);
  if (order.item === "cake") {
    return {
      statusCode: 409,
      body: JSON.stringify({ error: "SoldOut", item: order.item }),
    };
  }
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: checkout.env().orders,
      MessageBody: JSON.stringify(order),
    }),
  );
  return { item: order.item, status: "accepted" };
};
