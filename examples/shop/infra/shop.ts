import { api, router } from "@notation/aws/api-gateway";
import { kv } from "@notation/cloudflare/resources";
import { deployment } from "@notation/core";
import { consumed } from "infra/consumed";
import { checkout } from "runtime/checkout";
import { price } from "runtime/price";
import { ship } from "runtime/ship";
import "runtime/views-count";
import "runtime/views-record";
import { Order } from "shared/schema";

const { app, stage } = deployment();

export const orders = consumed(
  { id: "orders", schema: Order, visibilityTimeout: 60 },
  () => ship,
);

const shopApi = api({ id: "shop" });
const routes = router(shopApi);
routes.get("/prices/{item}", () => price);
routes.post("/orders", () => checkout);

export const counts = new kv.KVNamespace("view-counts", {
  config: { Title: `${app}--${stage}--view-counts` },
});
