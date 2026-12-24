import { api, router } from "@notation/aws/api-gateway";
import { eventSourceMapping } from "@notation/aws/lambda";
import { queue } from "@notation/aws/sqs";
import { kv } from "@notation/cloudflare/resources";
import { deployment } from "@notation/core";
import { checkout } from "runtime/checkout";
import { price } from "runtime/price";
import { ship } from "runtime/ship";
import "runtime/views-count";
import "runtime/views-record";
import { Order } from "shared/schema";

const { app, stage } = deployment();

export const failed = queue({ id: "failed-orders", schema: Order });

export const orders = queue({
  id: "orders",
  schema: Order,
  visibilityTimeout: 60,
  deadLetterQueue: { queue: failed, maxReceiveCount: 3 },
});

const shopApi = api({ id: "shop" });
const routes = router(shopApi);
routes.get("/prices/{item}", () => price);
routes.post("/orders", () => checkout);

eventSourceMapping({
  source: orders,
  target: () => ship,
  reportBatchItemFailures: true,
});

export const counts = new kv.KVNamespace("view-counts", {
  config: { Title: `${app}--${stage}--view-counts` },
});
