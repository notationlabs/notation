import { expect, expectTypeOf, it } from "vitest";
import { kv as ordinary, workers as stateful } from "src/resources";
import { kv, workers } from "src/stateless";

it("exports only supported stateless resources", () => {
  expect(Object.keys(kv).sort()).toEqual(["KVNamespace", "KVValue"]);
  expect(Object.keys(workers).sort()).toEqual([
    "WorkerScript",
    "WorkerSubdomain",
  ]);
  type Options = ConstructorParameters<typeof workers.WorkerScript>[1];
  expectTypeOf<Omit<Options["config"], "Secrets">>().toExtend<
    Omit<stateful.WorkerScriptInstance["config"], "Secrets">
  >();
  expectTypeOf<keyof Options>().toEqualTypeOf<
    "config" | "dependencies" | "name" | "owner" | "service" | "expect"
  >();
});

it("requires a stateless namespace for KVValue", () => {
  const namespace = new ordinary.KVNamespace("parent", {
    config: { Title: "config" },
  });
  expect(
    () =>
      new kv.KVValue("child", {
        config: { Key: "color", Value: "red" },
        // @ts-expect-error A stateful namespace has no stateless driver.
        dependencies: { namespace },
      }),
  ).toThrow("Expected a stateless dependency");
});
