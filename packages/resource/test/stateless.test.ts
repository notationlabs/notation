import { expect, expectTypeOf, it } from "vitest";
import {
  collectResourceGraph,
  onEvaluationEnd,
  stateless,
  type OutputRef,
} from "src";
import {
  TestResource,
  testResourceConfig,
  testResourceOutput,
} from "./resource.doubles";

const Stateless = stateless(TestResource, {
  config: ["requiredParam", "hiddenParam"],
  async deploy(resource) {
    expectTypeOf(resource.read).toBeFunction();
    expectTypeOf(resource.update).toBeFunction();
    expectTypeOf(resource.find).toBeNullable();
    return testResourceOutput;
  },
});

it("exposes typed outputs but not stateful operations", () => {
  const item = new Stateless("item", { config: testResourceConfig });
  expectTypeOf(item.outputRef("primaryKey")).toEqualTypeOf<OutputRef<string>>();
  expectTypeOf(item).not.toExtend<InstanceType<typeof TestResource>>();

  for (const key of ["create", "delete", "driver", "~state"]) {
    expect(item).not.toHaveProperty(key);
  }
});

it("can narrow the config but cannot invent fields or drop required ones", () => {
  const deploy = async () => testResourceOutput;
  stateless(TestResource, {
    // @ts-expect-error Only fields declared by TestResource are available.
    config: ["requiredParam", "hiddenParam", "extra"],
    deploy,
  });
  stateless(TestResource, {
    // @ts-expect-error requiredParam must remain configurable.
    config: ["hiddenParam"],
    deploy,
  });
  const config = { ...testResourceConfig, optionalSecondaryKey: 1 };
  expect(
    () =>
      new Stateless("item", {
        // @ts-expect-error The stateless driver excludes optionalSecondaryKey.
        config,
      }),
  ).toThrow("Cannot observe optionalSecondaryKey");
});

it("rejects a stateful declaration added at the end of a stateless evaluation", async () => {
  await expect(
    collectResourceGraph(
      () => {
        new Stateless("first", { config: testResourceConfig });
        onEvaluationEnd(() => {
          new TestResource("last", { config: testResourceConfig });
        });
      },
      { mode: "stateless" },
    ),
  ).rejects.toThrow("last is stateful, but this deployment is stateless");
});

it("rejects stateless declarations in a stateful deployment", async () => {
  await expect(
    collectResourceGraph(() => {
      new TestResource("first", { config: testResourceConfig });
      new Stateless("last", { config: testResourceConfig });
    }),
  ).rejects.toThrow("last is stateless, but this deployment is stateful");
});
