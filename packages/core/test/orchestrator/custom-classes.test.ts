import { resource, type BaseResource } from "@notation/resource";
import { customClasses } from "src/orchestrator/custom-classes";
import * as v from "valibot";
import { expect, it, vi } from "vitest";

const defineHost = (
  type: "std/test/Host" | "std/extra/Host" = "std/test/Host",
  provider = "@notation/std/resources",
) =>
  resource({
    type,
    provider,
    deletes: false,
  })
    .defineSchema({
      Name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: v.string(),
      },
    })
    .defineOperations({
      create: async () => {},
      read: async () => ({ Name: "host" }),
      delete: async () => {},
    });
const Host = defineHost();
const OptionalHost = defineHost(
  "std/extra/Host",
  "@notation/std/resources/extra",
);
// The instance type of the class has abstract members.
const Extendable: new (id: string, args: never) => any = Host as never;

vi.mock("src/provisioner/resource-registry", () => ({
  loadProviderRegistry: async (packages: string[]) => ({
    registry: new Map(
      [Host, OptionalHost]
        .filter(({ provider }) => packages.includes(provider))
        .map((Class) => [Class.type, Class]),
    ),
    failures: [],
  }),
}));

const args = { config: { Name: "host" } } as never;
const changesOf = async (host: unknown) => {
  const found = await customClasses([host as BaseResource]);
  return found.get(host as BaseResource);
};

it("accepts the shipped class, and a class that only adds to it", async () => {
  class Named extends Extendable {
    label = "named";
    async deriveParams() {
      return { Name: "derived" };
    }
  }
  const Derived = Host.requireDependencies<{ other: BaseResource }>()
    // The function runs in the app for both engines.
    .deriveParams(() => ({ Name: "derived" }));
  for (const Class of [Host, Named, Derived]) {
    expect(await changesOf(new Class("host", args))).toBeUndefined();
  }
});

it("finds the shipped class of an optional service at its subpath", async () => {
  expect(await changesOf(new OptionalHost("host", args))).toBeUndefined();
});

it("names each member that a class changes, also through a class between them", async () => {
  class Kept extends Extendable {
    static blocksDeleteOf = ["std/fs/File" as const];
    static deletes = "host data";
    get rejectChange() {
      return () => "Never";
    }
  }
  class Logged extends Kept {
    create = async () => {};
  }
  expect(await changesOf(new Logged("host", args))).toMatchObject({
    name: "Logged",
    changes: ["create", "rejectChange", "blocksDeleteOf", "deletes"],
  });
});

it("reports an operation that was replaced on the resource", async () => {
  const host = Object.assign(new Host("host", args), {
    delete: async () => {},
  });
  expect(await changesOf(host)).toMatchObject({
    name: "",
    changes: ["delete"],
  });
});

it("reports a class of the same type that doesn't extend the shipped one", async () => {
  const Copy = defineHost();
  expect(await changesOf(new Copy("host", args))).toMatchObject({
    name: "",
    changes: [],
  });
});

it("ignores the types of other packages", async () => {
  const Other = resource<{
    Key: { Name: string };
    CreateParams: {};
    UpdateParams: {};
    ReadResult: { Name: string };
  }>({ type: "acme/test/Host", provider: "@acme/host", deletes: false })
    .defineSchema({
      Name: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
    })
    .defineOperations({
      create: async () => ({ Name: "" }),
      delete: async () => {},
    });
  expect(
    await changesOf(new Other("host", { config: {} } as never)),
  ).toBeUndefined();
});
