import * as v from "valibot";
import { resource } from "../helpers/resources";
import { describe, expect, it } from "vitest";
import { decideAction, decideDriftAction } from "../../src/plan";

const Document = resource({
  type: "test/plan/document",
  deletes: false,
  provider: "test",
})
  .defineSchema({
    key: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    value: { propertyType: "param", presence: "required", value: v.unknown() },
  } as any)
  .defineOperations({
    create: async () => undefined,
    read: async () => ({}) as any,
    update: async () => undefined,
    delete: async () => undefined,
  });

describe("decideDriftAction", () => {
  it("plans an update when the remote holds an object where code has an array", () => {
    const document = new Document("doc", { config: { key: "k" } as any });
    const params = { key: "k", value: { routes: ["a"] } };
    expect(
      decideDriftAction({
        resource: document,
        params,
        driftRead: {
          kind: "present",
          output: { key: "k", value: { routes: { 0: "a" } } },
          invalidFields: [],
        },
      }),
    ).toMatchObject({
      decision: "drift-update",
      patch: { value: { routes: ["a"] } },
      diff: { updated: { value: { routes: ["a"] } } },
    });
  });
});

// `retention` is unset in the remote when config leaves it unset, so it
// declares `default: null`. `label` declares no default, and `zone` forces
// replacement.
const Bucket = resource({
  type: "test/plan/bucket",
  deletes: false,
  provider: "test",
})
  .defineSchema({
    key: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    retention: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(v.number()),
      default: null,
    },
    label: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(v.string()),
    },
    zone: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.nullable(v.string()),
      default: null,
    },
  } as any)
  .defineOperations({
    create: async () => undefined,
    read: async () => ({}) as any,
    update: async () => undefined,
    delete: async () => undefined,
  });

const bucket = new Bucket("bucket", { config: { key: "k" } as any });

function drift(
  params: Record<string, unknown>,
  output: Record<string, unknown>,
  invalidFields: string[] = [],
) {
  return decideDriftAction({
    resource: bucket,
    params: { key: "k", ...params },
    driftRead: {
      kind: "present",
      output: { key: "k", ...output },
      invalidFields,
    },
  });
}

function plan(
  recorded: Record<string, unknown>,
  params: Record<string, unknown>,
) {
  return decideAction({
    resource: bucket,
    stateNode: {
      id: "bucket",
      type: "test/plan/bucket",
      lastOperation: "update",
      params: { key: "k", ...recorded },
      output: { key: "k", ...recorded },
    } as any,
    params: { key: "k", ...params },
  });
}

describe("null and undefined in drift", () => {
  it("compares a param with a read that returns null", () => {
    expect(drift({ label: "a" }, { label: null })).toMatchObject({
      decision: "drift-update",
      patch: { label: "a" },
    });
  });

  it("skips a param that the read does not return", () => {
    expect(drift({ label: "a" }, {})).toEqual({ decision: "noop" });
  });

  it("skips a read of null for a param without a default that config leaves unset", () => {
    expect(drift({}, { label: null })).toEqual({ decision: "noop" });
  });
});

describe("defaults in drift", () => {
  it("compares the default of a param that config leaves unset with the read", () => {
    expect(drift({}, { retention: 30 })).toMatchObject({
      decision: "drift-update",
      patch: { retention: null },
      remote: { retention: 30 },
    });
  });

  it("plans an update when the read is null and config sets a value", () => {
    expect(drift({ retention: 30 }, { retention: null })).toMatchObject({
      decision: "drift-update",
      patch: { retention: 30 },
    });
  });

  it("plans nothing when the read matches the default", () => {
    expect(drift({}, { retention: null })).toEqual({ decision: "noop" });
  });

  it("does not fill the read with the default", () => {
    expect(drift({ retention: 30 }, {})).toEqual({ decision: "noop" });
  });

  it("skips an invalid value of a param with a default that would replace the resource", () => {
    expect(drift({}, { zone: 7 }, ["zone"])).toEqual({ decision: "noop" });
  });

  it("replaces the resource when a param that forces replacement differs from its default", () => {
    expect(drift({}, { zone: "eu" })).toMatchObject({
      decision: "drift-replace",
      patch: { zone: null },
    });
  });
});

describe("defaults and null in the plan", () => {
  it("plans nothing when neither state nor config sets a param with a default", () => {
    expect(plan({}, {})).toEqual({ decision: "noop" });
  });

  it("compares state that holds the default with config that leaves it unset", () => {
    expect(plan({ retention: null }, {})).toEqual({ decision: "noop" });
  });

  it("plans an update to the default when config stops setting a param", () => {
    expect(plan({ retention: 30 }, {})).toMatchObject({
      decision: "update",
      patch: { retention: null },
    });
  });

  it("plans nothing for a param without a default that neither side sets", () => {
    expect(plan({}, { label: undefined })).toEqual({ decision: "noop" });
  });

  it("plans an update when config sets null where state has a value", () => {
    expect(plan({ label: "a" }, { label: null })).toMatchObject({
      decision: "update",
      patch: { label: null },
    });
  });

  it("plans nothing for state with null after a JSON round trip", () => {
    const params = { retention: null, label: null };
    const recorded = JSON.parse(JSON.stringify(params));
    expect(plan(recorded, params)).toEqual({ decision: "noop" });
  });
});

describe("an untested resource", () => {
  const Example = resource({
    type: "test/plan/example",
    provider: "test",
    untested: true,
    deletes: false,
  })
    .defineSchema(Document.schema as any)
    .defineOperations({
      create: async () => undefined,
      read: async () => ({}) as any,
      update: async () => undefined,
      delete: async () => undefined,
    });
  const example = new Example("example", { config: { key: "k" } as any });
  const params = { key: "k", value: "a" };
  const stateNode = {
    id: example.id,
    type: example.type,
    params,
    output: params,
    lastOperation: "create",
  } as any;
  const message = "Cannot replace an untested resource.";

  it("allows an update and refuses a key change", () => {
    expect(
      decideAction({
        resource: example,
        stateNode,
        params: { ...params, value: "b" },
      }).decision,
    ).toBe("update");
    expect(() =>
      decideAction({
        resource: example,
        stateNode,
        params: { ...params, key: "other" },
      }),
    ).toThrow(message);
  });

  it.each([true, false])(
    "refuses --replace with overrideLossProtection=%s",
    (overrideLossProtection) => {
      expect(() =>
        decideAction({
          resource: example,
          stateNode,
          params,
          replaceOverride: { overrideLossProtection },
        }),
      ).toThrow(message);
    },
  );

  it("refuses drift and a cascade that would replace it", () => {
    expect(() =>
      decideDriftAction({
        resource: example,
        params,
        driftRead: {
          kind: "present",
          output: { ...params, key: "other" },
          invalidFields: [],
        },
      }),
    ).toThrow(message);
    expect(Example.rejectChange!(params, params, { replace: true })).toBe(
      message,
    );
    expect(
      Example.rejectChange!(params, undefined, { replace: false }),
    ).toBeUndefined();
  });
});
