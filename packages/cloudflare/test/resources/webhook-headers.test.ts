import { describe, expect, it } from "vitest";
import { readHeaders } from "src/resources/webhook-headers";

const desired = {
  Headers: { "X-Stage": "dev" },
  SecretHeaders: { Authorization: "Bearer a" },
};

describe("readHeaders", () => {
  it("returns the config when only the order, case or hidden values differ", () => {
    const stored = [
      { name: "authorization", secret: true },
      { name: "x-stage", value: "dev", secret: false },
    ];
    expect(readHeaders(stored, desired)).toEqual(desired);
  });

  it("returns no headers when Cloudflare leaves them out", () => {
    expect(readHeaders(undefined, undefined)).toEqual({
      Headers: {},
      SecretHeaders: {},
    });
  });

  it("doesn't compare the value of a credential", () => {
    const Headers = { "X-Key": { $credential: {} } as any };
    expect(readHeaders([{ name: "X-Key", value: "a" }], { Headers })).toEqual({
      Headers,
      SecretHeaders: {},
    });
  });

  it("returns what Cloudflare has when it differs", () => {
    const stored = [
      { name: "X-Stage", value: "prod" },
      { name: "Authorization", value: "visible" },
      { name: "X-New", secret: true },
    ];
    expect(readHeaders(stored, desired)).toEqual({
      Headers: { "X-Stage": "prod", Authorization: "visible" },
      SecretHeaders: { "X-New": "(not returned)" },
    });
  });
});
