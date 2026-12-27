import { $lambda, apiGateway, type LambdaHandler } from "@notation/aws/lambda";

const prices: Record<string, number> = { tea: 350, cake: 1200, piano: 90000 };

export const price = $lambda({
  id: "price",
  event: () => apiGateway.schema(null),
});

export const handler: LambdaHandler<typeof price> = async (event) => {
  const item = event.pathParameters?.item ?? "";
  const quantity = Number(event.queryStringParameters?.quantity ?? 1);
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    return {
      statusCode: 400,
      body: JSON.stringify({ error: "UnreadableParameter", name: "quantity" }),
    };
  }
  if (!Object.hasOwn(prices, item)) {
    return {
      statusCode: 404,
      body: JSON.stringify({ error: "UnknownItem", item }),
    };
  }
  return { item, pence: prices[item] * quantity };
};
