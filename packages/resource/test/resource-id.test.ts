import { resourceIdFor, resourceName } from "src";
import { expect, it } from "vitest";

it("qualifies a published provider by package, including its scope", () => {
  const id = (provider: string) =>
    resourceIdFor({ type: "vendor/storage/HTTPServer", provider }, "team:api");
  expect(id("@acme/cloud/resources")).toBe("@acme/cloud:http-server:team:api");
  expect(id("cloud/storage")).toBe("cloud:http-server:team:api");
  expect(id("@notation/factory-railway")).toBe(
    "@notation/factory-railway:http-server:team:api",
  );
  expect(resourceName(id("@acme/cloud"))).toBe("team:api");
});

it("keeps a complete old ID even when it looks like a new ID", () => {
  expect(
    resourceIdFor(
      {
        type: "cloudflare/kv/KVNamespace",
        provider: "@notation/cloudflare/resources",
      },
      "cloudflare:kv-namespace:orders",
    ),
  ).toBe("cloudflare:kv-namespace:cloudflare:kv-namespace:orders");
});
