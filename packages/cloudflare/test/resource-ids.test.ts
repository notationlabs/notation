import { collectResourceGraph } from "@notation/resource";
import { D1Database } from "src/resources/d1/d1-database";
import { KVNamespace } from "src/resources/kv/kv-namespace";
import { expect, it } from "vitest";

it("lets a KV namespace and a D1 database share a name", async () => {
  const graph = await collectResourceGraph(() => {
    new KVNamespace("orders", { config: { Title: "orders" } });
    new D1Database("orders", { config: { DatabaseName: "orders" } });
  });
  expect(KVNamespace.product).toBe("kv-namespace");
  expect(D1Database.product).toBe("d1-database");
  expect(graph.resources.map(({ id }) => id)).toEqual([
    "cloudflare:kv-namespace:orders",
    "cloudflare:d1-database:orders",
  ]);
});
