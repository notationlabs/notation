import { afterEach, expect, it, vi } from "vitest";
import {
  checkCredentials,
  providerCredentials,
} from "src/resources/credentials";
import { calls, fail, mockFetch, ok } from "../mock-api";

const account = "acc";
const legacy = "a".repeat(40);
const api = "https://api.cloudflare.com/client/v4";
const userPath = api + "/user/tokens/verify";
const accountPath = api + "/accounts/acc/tokens/verify";
const active = () => ok({ status: "active" });

afterEach(() => {
  calls.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([
  ["cfut_user", userPath],
  ["cfat_account", accountPath],
  [legacy, userPath],
])(
  "verifies %s with the supplied token and no account read",
  async (token, url) => {
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "unrelated");
    let authorization: string | null = null;
    mockFetch((_, headers) => {
      authorization = new Headers(headers).get("Authorization");
      return active();
    });
    expect(await checkCredentials({ account, token })).toEqual({
      name: "Cloudflare",
      account,
    });
    expect(authorization).toBe(`Bearer ${token}`);
    expect(calls).toEqual([{ method: "GET", url, body: undefined }]);
  },
);

it.each([401, 403, 400])(
  "checks an older account token after a user token rejection (%i)",
  async (status) => {
    mockFetch(({ url }) => (url === userPath ? fail(status, 1000) : active()));
    expect(await checkCredentials({ account, token: legacy })).toEqual({
      name: "Cloudflare",
      account,
    });
    expect(calls.map((call) => call.url)).toEqual([userPath, accountPath]);
  },
);

it.each([
  () => fail(429, 971),
  () => fail(500, 1000),
  () => fail(400, 6003),
  () => new Response("invalid JSON"),
  () => {
    throw new TypeError(legacy);
  },
])("stops on a failure other than authentication", async (respond) => {
  mockFetch(respond);
  const result = await checkCredentials({ account, token: legacy });
  expect(result).toMatchObject({
    message: "Could not verify the Cloudflare API token",
  });
  expect(JSON.stringify(result)).not.toContain(legacy);
  expect(calls).toHaveLength(1);
});

it.each(["cfut_user", "cfat_account", legacy])(
  "never prints rejected token %s",
  async (token) => {
    mockFetch(() => fail(401, 1000, token));
    const result = await checkCredentials({ account, token });
    expect(result).toMatchObject({
      message: "Cloudflare rejected the API token",
      fix: { command: expect.stringContaining("CLOUDFLARE_API_TOKEN") },
    });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(calls).toHaveLength(token === legacy ? 2 : 1);
  },
);

it("stops when the token is inactive", async () => {
  mockFetch(() => ok({ status: "expired" }));
  expect(await checkCredentials({ account, token: legacy })).toMatchObject({
    message: "The Cloudflare API token is inactive",
  });
  expect(calls).toHaveLength(1);
});

it.each(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"])(
  "asks for %s before sending a request",
  async (key) => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", account);
    vi.stubEnv("CLOUDFLARE_API_TOKEN", legacy);
    vi.stubEnv(key, undefined);
    mockFetch(active);
    expect(await checkCredentials(providerCredentials())).toMatchObject({
      message: expect.stringContaining(key),
      fix: { command: expect.stringContaining(key) },
    });
    expect(calls).toHaveLength(0);
  },
);
