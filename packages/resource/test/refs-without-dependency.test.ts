import { describe, expect, expectTypeOf, it } from "vitest";
import {
  OutputRefStringError,
  isOwnPhysicalName,
  ownPhysicalName,
  resource,
  type StateRef,
} from "src";
import type { ContributionInput } from "src/resource";
import { object, string } from "./validators";

type Statement = { Resource: string };

const Worker = resource<{
  Key: { Name: string };
  CreateParams: {
    Name: string;
    Path: string;
    Label?: string;
    Secret?: string;
    Sources?: string[];
    Bindings?: Statement[];
  };
  UpdateParams: { Label?: string; Sources?: string[]; Bindings?: Statement[] };
  ReadResult: { Id: string; Etag: string; Arn: string; Token: string };
}>({ type: "test/refs/worker", deletes: false, provider: "test" })
  .defineSchema({
    Name: {
      propertyType: "param",
      value: string(),
      presence: "required",
      secondaryKey: true,
      immutable: true,
      physicalName: { maxLength: 64 },
    },
    Path: {
      propertyType: "param",
      value: string(),
      presence: "required",
      immutable: true,
    },
    Label: { propertyType: "param", value: string(), presence: "optional" },
    Secret: {
      propertyType: "param",
      value: string(),
      presence: "optional",
      immutable: true,
      hidden: true,
    },
    Sources: {
      propertyType: "param",
      value: object<string[]>(),
      presence: "optional",
      collect: (items: any[]) => items.flat(),
    },
    Bindings: {
      propertyType: "param",
      value: object<Statement[]>(),
      presence: "optional",
      collect: (items: any[]) => items.flat(),
    },
    Id: {
      propertyType: "computed",
      value: string(),
      presence: "required",
      primaryKey: true,
    },
    Etag: { propertyType: "computed", value: string(), presence: "required" },
    Arn: {
      propertyType: "computed",
      value: string(),
      presence: "required",
      immutable: true,
    },
    Token: {
      propertyType: "computed",
      value: string(),
      presence: "required",
      immutable: true,
      hidden: true,
    },
  })
  .defineOperations({
    create: async () => ({ Id: "1", Etag: "1", Arn: "a", Token: "t" }),
    update: async () => undefined,
    delete: async () => undefined,
  });

describe("~state refs", () => {
  it("is typed as an output that may be missing", () => {
    const binder = new Worker("binder", { config: { Path: "/" } });
    expectTypeOf(binder["~state"].outputRef("Name")).toEqualTypeOf<
      StateRef<string>
    >();
  });

  it("reads a param that only a replace changes, and marks its target", () => {
    const binder = new Worker("binder", { config: { Path: "/" } });
    expect(binder.isStateRefTarget()).toBe(false);
    binder["~state"].outputRef("Name");
    binder["~state"].outputRef("Path");
    expect(binder.isStateRefTarget()).toBe(true);
  });

  it("throws for an output that an update can change", () => {
    const binder = new Worker("binder", { config: { Path: "/" } });
    expect(() => binder["~state"].outputRef("Label")).toThrow(
      "Cannot read Label of test:worker:binder from state: ~state can read only an output that only a replace changes, which is a param that is immutable, primaryKey or secondaryKey, or that has physicalName, or a computed output that is immutable or primaryKey",
    );
    expect(() => binder["~state"].outputRef("Etag")).toThrow(
      "Cannot read Etag of test:worker:binder from state",
    );
  });

  it("reads a computed output that is immutable or primaryKey", () => {
    const binder = new Worker("binder", { config: { Path: "/" } });
    binder["~state"].outputRef("Arn");
    binder["~state"].outputRef("Id");
    expect(binder.isStateRefTarget()).toBe(true);
  });

  it("throws for a hidden param, which the state record does not hold", () => {
    const binder = new Worker("binder", { config: { Path: "/" } });
    expect(() => binder["~state"].outputRef("Secret")).toThrow(
      "Cannot read Secret of test:worker:binder from state: it is a hidden param, which the state record does not hold",
    );
    expect(binder.isStateRefTarget()).toBe(false);
  });

  it("throws for a hidden output, which the state record does not hold", () => {
    const binder = new Worker("binder", { config: { Path: "/" } });
    expect(() => binder["~state"].outputRef("Token")).toThrow(
      "Cannot read Token of test:worker:binder from state: it is a hidden output, which the state record does not hold",
    );
  });

  it("adds no dependency, and resolves from the recorded outputs, to undefined for one with no record", async () => {
    const host = new Worker("host", { config: { Path: "/" } });
    const binder = new Worker("binder", { config: { Path: "/" } });
    const absent = new Worker("absent", { config: { Path: "/" } });
    host.contribute({
      Sources: [
        binder["~state"].outputRef("Name"),
        absent["~state"].outputRef("Name"),
      ],
    });

    expect(host.getDependencies()).toEqual([]);
    const recordedOutputs = {
      "test:worker:binder": { outputs: { Name: "binder-1" } },
      "test:worker:absent": null,
    };
    expect(await host.getParams({ recordedOutputs })).toMatchObject({
      Sources: ["binder-1", undefined],
    });
    expect(await host.planParams({ recordedOutputs })).toMatchObject({
      Sources: ["binder-1", undefined],
    });
  });

  // A test schema types the items of `collect` as `any`, so `contribute`
  // takes any value. These check the type that a typed `collect` gives.
  it("fits a contribution only where the value can be undefined", () => {
    const binder = new Worker("binder", { config: { Path: "/" } });
    const name = binder["~state"].outputRef("Name");
    const optional: ContributionInput<{ Sources: (string | undefined)[] }> = {
      Sources: [name],
    };
    const required: ContributionInput<{ Sources: string[] }> = {
      // @ts-expect-error a source can't be undefined
      Sources: [name],
    };
    void [optional, required];
  });

  it("throws when config holds one", () => {
    const binder = new Worker("binder", { config: { Path: "/" } });
    const host = new Worker("host", {
      config: {
        Path: "/",
        // @ts-expect-error config doesn't take a ~state ref
        Sources: [binder["~state"].outputRef("Name")],
      },
    });

    expect(() => host.getDependencies()).toThrow(
      "The config of test:worker:host holds a ~state ref to test:worker:binder. A ~state ref can only be placed in a contribution.",
    );
  });

  it("throws when the outputs in state were not read for the target", async () => {
    const host = new Worker("host", { config: { Path: "/" } });
    const binder = new Worker("binder", { config: { Path: "/" } });
    host.contribute({ Sources: [binder["~state"].outputRef("Name")] });

    await expect(host.getParams({ recordedOutputs: {} })).rejects.toThrow(
      "Output test:worker:binder.Name is read from state, but the outputs in state were not read for test:worker:binder.",
    );
  });

  it("can't be turned into a string", () => {
    const binder = new Worker("binder", { config: { Path: "/" } });
    expect(() => `${binder["~state"].outputRef("Name")}`).toThrow(
      OutputRefStringError,
    );
  });
});

describe("a ref to the resource's own physicalName param", () => {
  it("adds no dependency, and stands in the params until the name is filled in", async () => {
    const worker = new Worker("worker", { config: { Path: "/" } });
    worker.contribute({ Bindings: [{ Resource: worker.outputRef("Name") }] });

    expect(worker.getDependencies()).toEqual([]);
    const params = (await worker.getParams()) as { Bindings: Statement[] };
    expect(params.Bindings).toEqual([{ Resource: ownPhysicalName("Name") }]);
    expect(isOwnPhysicalName(params.Bindings[0]!.Resource)).toBe(true);
  });

  it("is a dependency when it names another output of the resource", () => {
    const worker = new Worker("worker", { config: { Path: "/" } });
    worker.contribute({ Bindings: [{ Resource: worker.outputRef("Id") }] });

    expect(worker.getDependencies()).toEqual([worker]);
  });
});
