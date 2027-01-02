import { beforeEach, expect, it } from "vitest";
import {
  OutputRef,
  all,
  clearSensitiveValues,
  credentialMarker,
  hideSensitive,
  isSensitiveMarker,
  lacksSensitiveValue,
  resource,
  revealSensitive,
  UNKNOWN_AFTER_APPLY,
  type BaseResource,
  type Schema,
  type StandardSchemaV1,
} from "src/index";
import { string } from "./validators";

beforeEach(clearSensitiveValues);

const schema = {
  Id: { propertyType: "param", primaryKey: true, sensitive: true },
  Whole: { propertyType: "param", sensitive: true },
  Env: { propertyType: "param", sensitive: { path: ["Variables", "*"] } },
  Containers: {
    propertyType: "param",
    sensitive: [
      { path: ["*", "env", "*", "*"], except: ["name"] },
      { path: ["*", "log", "*"], except: ["group"] },
    ],
  },
} as unknown as Schema;
const subject = { qualifiedId: "test:item:app", schema };
const hide = (values: Record<string, unknown>, qualifiedId = "test:item:app") =>
  hideSensitive({ ...subject, qualifiedId }, values) as Record<string, any>;
const marker = { $sensitive: expect.stringMatching(/^scrypt:[0-9a-f]{32}$/) };

it("replaces a whole field, or only the values at a path", () => {
  const values = {
    Id: "a-key",
    Whole: { user: "u", password: "p" },
    Env: { Variables: { A: "1", B: "1", Gone: undefined }, Other: "shown" },
    Containers: [
      {
        name: "web",
        env: [{ name: "KEY", value: "x", Value: "y" }],
        log: { group: "/app", token: "t" },
      },
    ],
    Plain: "shown",
  };
  const hidden = hide(values);

  expect(hidden).toEqual({
    Id: "a-key",
    Whole: marker,
    Env: { Variables: { A: marker, B: marker }, Other: "shown" },
    Containers: [
      {
        name: "web",
        env: [{ name: "KEY", value: marker, Value: marker }],
        log: { group: "/app", token: marker },
      },
    ],
    Plain: "shown",
  });
  expect(hidden.Env.Variables.A).not.toEqual(hidden.Env.Variables.B);
  expect(revealSensitive(hidden)).toEqual(values);
  expect(hide(hidden)).toEqual(hidden);
});

it("gives a value the same hash in every process, and another in another resource", () => {
  const first = hide({ Whole: { b: 1, a: 2 } });
  clearSensitiveValues();

  expect(lacksSensitiveValue(first)).toBe(true);
  expect(hide({ Whole: { a: 2, b: 1 } })).toEqual(first);
  expect(lacksSensitiveValue(first)).toBe(false);
  expect(hide({ Whole: { a: 2, b: 1 } }, "test:item:other")).not.toEqual(first);
  expect(isSensitiveMarker(first.Whole)).toBe(true);
});

it("keeps credentials and unknown values apart, and hides the whole value once it is known", () => {
  const credential = credentialMarker("test:item:source", "Key", "1");
  expect(
    hide({
      Whole: { user: "u", password: credential },
      Env: { Variables: credential },
    }),
  ).toEqual({
    Whole: { user: marker, password: credential },
    Env: { Variables: credential },
  });

  const partly = hide({ Whole: { user: "u", url: UNKNOWN_AFTER_APPLY } });
  expect(partly.Whole).toEqual({ user: marker, url: UNKNOWN_AFTER_APPLY });
  expect(hide({ Whole: { ...partly.Whole, url: "x" } })).toEqual(
    hide({ Whole: { user: "u", url: "x" } }),
  );
});

it("keeps a ref, a derived value and an own name at any level of the path", () => {
  const ref = new OutputRef({ id: "source" } as BaseResource, ["Value"]);
  for (const value of [ref, all([ref]), { "~physicalName": "Name" }]) {
    const hidden = hide({
      Whole: value,
      Env: { Variables: value },
      Containers: [{ env: value, log: { token: value } }],
    });
    expect(hidden.Whole).toBe(value);
    expect(hidden.Env.Variables).toBe(value);
    expect(hidden.Containers[0].env).toBe(value);
    expect(hidden.Containers[0].log.token).toBe(value);
  }
});

it("shows the message of an invalid value only outside the sensitive paths", async () => {
  const check = (issuePath: string[]) => {
    const Item = resource<{
      Key: { name: string };
      CreateParams: { name: string; Containers: object[] };
      UpdateParams: { Containers: object[] };
      ReadResult: void;
    }>({ type: "test/sensitive/value", deletes: false, provider: "test" })
      .defineSchema({
        name: {
          propertyType: "param",
          primaryKey: true,
          immutable: true,
          presence: "required",
          value: string(),
        },
        Containers: {
          propertyType: "param",
          presence: "required",
          sensitive: { path: ["*", "env", "*"], except: ["name"] },
          value: {
            "~standard": {
              version: 1,
              vendor: "test",
              validate: () => ({
                issues: [{ path: issuePath, message: "Received 42" }],
              }),
            },
          } as StandardSchemaV1<object[], object[]>,
        },
      } as const)
      .defineOperations({
        create: async () => {},
        update: async () => {},
        delete: async () => {},
      });
    return () =>
      new Item("a", { config: { name: "a", Containers: [{ env: {} }] } });
  };

  for (const shown of ["0.image", "0.env.name"]) {
    expect(check(shown.split("."))).toThrow(`${shown}: Received 42`);
  }
  for (const hidden of ["0", "0.env", "0.env.KEY", "0.env.KEY.inside"]) {
    expect(check(hidden.split("."))).toThrow(
      `${hidden}: Invalid sensitive value`,
    );
  }
});
