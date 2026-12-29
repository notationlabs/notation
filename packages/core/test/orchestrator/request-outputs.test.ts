import type { BaseResource } from "@notation/resource";
import { outputsPerRequest } from "src/orchestrator/request-outputs";
import { expect, it } from "vitest";

const make = (id: string) => ({ id, output: null }) as unknown as BaseResource;
const pause = () => new Promise((resolve) => setTimeout(resolve, 1));

it("keeps the outputs of requests that run at the same time apart", async () => {
  const shop = make("shop");
  const outputs = outputsPerRequest([shop]);
  const request = (output: unknown) =>
    outputs.run(async () => {
      Object.assign(shop, { output });
      await pause();
      return shop.output;
    });
  expect(await Promise.all(["a", null, "c"].map(request))).toEqual([
    "a",
    null,
    "c",
  ]);
  // A request that doesn't set the output sees the last one.
  expect(outputs.run(() => shop.output)).toBe("c");
});

it("knows which outputs the request has read", async () => {
  const [shop, stock] = [make("shop"), make("stock")];
  const outputs = outputsPerRequest([shop, stock]);
  await outputs.run(async () => {
    Object.assign(stock, { output: "set" });
    void shop.output;
    await pause();
    expect(["shop", "stock"].filter(outputs.hasRead)).toEqual(["shop"]);
  });
  expect(outputs.run(() => outputs.hasRead("shop"))).toBe(false);
});
