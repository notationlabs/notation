import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ZoneSetting } from "src/resources/zones";
import { calls, fail, mockFetch, ok } from "../mock-api";

const key = { ZoneId: "zone", SettingId: "security_header" };
const hsts = { enabled: true, max_age: 300 };
const live = {
  strict_transport_security: { enabled: false, max_age: 0, nosniff: true },
};
const params = { ...key, Value: { strict_transport_security: hsts } };
const setting = new ZoneSetting("hsts", { config: params });

let editable: boolean;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  calls.length = 0;
  editable = true;
  mockFetch(() => ok({ id: key.SettingId, value: live, editable }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const patches = () =>
  calls
    .filter(({ method }) => method === "PATCH")
    .map(({ body }) => JSON.parse(body as string));

it("sends back the members that the config leaves out", async () => {
  await setting.create(params);
  await setting.update!(key, params, params, {} as any);
  const value = { strict_transport_security: { ...hsts, nosniff: true } };
  expect(patches()).toEqual([{ value }, { value }]);
});

it("reads only the members in the config", async () => {
  expect(await setting.read!(key, undefined, params)).toEqual({
    ...key,
    Value: { strict_transport_security: { enabled: false, max_age: 0 } },
  });
});

it("reads a number that Cloudflare returns as text", async () => {
  mockFetch(() => ok({ value: "125", editable: false }));
  const read = (Value: number) =>
    setting.read!(key, undefined, { ...key, Value });
  expect(await read(125)).toMatchObject({ Value: 125 });
  expect(await read(100)).toMatchObject({ Value: "125" });
});

it("refuses to remove a member", () => {
  const without = { strict_transport_security: { enabled: true } };
  const reject = (Value: any) =>
    ZoneSetting.rejectChange!(params, { ...key, Value }, { replace: false });
  expect(reject(without)).toContain("Value.strict_transport_security.max_age");
  expect(reject(params.Value)).toBeUndefined();
});

it("refuses a setting that the plan of the zone doesn't have", async () => {
  editable = false;
  await expect(setting.create(params)).rejects.toThrow("can't be changed");
  mockFetch(() => fail(400, 1003, "Undefined zone setting: security_header"));
  await expect(setting.create(params)).rejects.toThrow("has no setting");
  expect(patches()).toEqual([]);
});

it("leaves the value when it is deleted", async () => {
  await setting.delete(key, {} as any);
  expect(calls).toEqual([]);
});
