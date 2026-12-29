import { describe, expect, it } from "vitest";
import { resource } from "./helpers/resources";
import {
  createResourceRegistry,
  createResourceRegistryFromResources,
  resolveResourceClass,
} from "../src/resource-registry";

const TestResourceA = resource({
  type: "test/service/a",
  deletes: false,
  provider: "test",
})
  .defineSchema({})
  .defineOperations({
    create: (async () => ({})) as any,
    delete: async () => undefined,
  });

const TestResourceB = resource({
  type: "test/service/b",
  deletes: false,
  provider: "test",
})
  .defineSchema({})
  .defineOperations({
    create: (async () => ({})) as any,
    delete: async () => undefined,
  });

describe("resource registry", () => {
  it("registers resource classes by type", () => {
    const registry = createResourceRegistry([TestResourceA, TestResourceB]);

    expect(registry.get(TestResourceA.type)).toBe(TestResourceA);
    expect(registry.get(TestResourceB.type)).toBe(TestResourceB);
  });

  it("creates a registry from resource instances", () => {
    const resourceA = new TestResourceA("a");
    const resourceB = new TestResourceB("b");

    const registry = createResourceRegistryFromResources([
      resourceA,
      resourceB,
    ]);

    expect(registry.get(TestResourceA.type)).toBe(TestResourceA);
    expect(registry.get(TestResourceB.type)).toBe(TestResourceB);
  });

  it("returns undefined for missing resource type matches", () => {
    const registry = createResourceRegistry([TestResourceA]);

    expect(
      resolveResourceClass(registry, "test/service/unknown"),
    ).toBeUndefined();
  });
});
