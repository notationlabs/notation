import { describe, expect, it } from "vitest";
import {
  readHeaders,
  updateHeaders,
} from "src/resources/notifications/webhook-headers";

const stage = { name: "X-Stage", value: "dev" };
const auth = { name: "Authorization", value: "Bearer a", secret: true };

describe("readHeaders", () => {
  it("returns the config when only the order, case or hidden values differ", () => {
    const desired = [stage, auth];
    const stored = [
      { name: "authorization", secret: true },
      { name: "x-stage", value: "dev", secret: false },
    ];
    expect(readHeaders(stored, desired)).toBe(desired);
  });

  it("returns no headers when Cloudflare leaves them out", () => {
    expect(readHeaders(undefined, undefined)).toEqual([]);
  });

  it("doesn't compare the value of a credential", () => {
    const desired = [{ name: "X-Key", value: { $credential: {} } as any }];
    expect(readHeaders([{ name: "X-Key", value: "a" }], desired)).toBe(desired);
  });

  it.each([
    [[{ name: "X-Stage", value: "prod" }], [{ ...stage, value: "prod" }]],
    [[], []],
    [
      [stage, { name: "X-New", secret: true }],
      [stage, { name: "X-New", value: "(not returned)", secret: true }],
    ],
    [[{ name: "X-Stage", secret: true }], [{ ...stage, secret: true }]],
  ])("returns the stored headers %j when they differ", (stored, expected) => {
    expect(readHeaders(stored, [stage])).toEqual(expected);
  });
});

describe("updateHeaders", () => {
  it("leaves out the value of a secret header that deploy doesn't have", () => {
    const headers = [stage, { name: "Authorization", secret: true }];
    expect(updateHeaders(headers)).toEqual(headers);
  });

  it("refuses another header without a value", () => {
    expect(() => updateHeaders([{ name: "X-Key" }])).toThrow(
      "Set secret: true for it",
    );
  });
});
