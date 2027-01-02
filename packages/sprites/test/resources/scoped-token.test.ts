import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BaseResource,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { tokens } from "src/resources";

const YEAR = 31_536_000;
const now = Date.parse("2027-01-01T00:00:00Z");
const config = {
  Description: "hub",
  Ttl: YEAR,
  NamePrefix: "factory-",
  Sprites: { "*": ["read" as const, "create" as const] },
};

let requests: { call: string; version: string | null; body: unknown }[];
const answer = vi.fn<() => Response | Promise<Response>>();

beforeEach(() => {
  process.env.SPRITES_TOKEN = "fm2_parent";
  requests = [];
  vi.useFakeTimers({ now, toFake: ["Date"] });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const text = await request.text();
    requests.push({
      call: `${request.method} ${new URL(request.url).pathname}`,
      version: request.headers.get("Sprites-Api-Version"),
      body: text ? JSON.parse(text) : undefined,
    });
    return answer();
  });
});

const token = new tokens.ScopedToken("hub", { config });
const created = (more = {}) =>
  Response.json(
    {
      id: "root:child",
      token: "fm2_child",
      expires_at: "2028-01-01T00:00:00Z",
      ...more,
    },
    { status: 201 },
  );

describe("create", () => {
  it("narrows the token, and returns its key and value", async () => {
    answer.mockResolvedValue(created());
    expect(await token.create(config)).toEqual({
      TokenId: "root:child",
      ExpiresAt: "2028-01-01T00:00:00Z",
      Value: "fm2_child",
    });
    expect(requests).toEqual([
      {
        call: "POST /v1/tokens",
        version: "2026-12-01",
        body: {
          description: "hub",
          ttl: YEAR,
          name_prefix: "factory-",
          sprites: { "*": ["read", "create"] },
        },
      },
    ]);
  });

  it.each([null, "soon"])(
    "counts the lifetime itself if the answer's expiry is %s",
    async (expires_at) => {
      answer.mockResolvedValue(created({ expires_at }));
      expect(await token.create(config)).toMatchObject({
        ExpiresAt: "2028-01-01T00:00:00.000Z",
      });
    },
  );

  it("doesn't know the outcome when no usable answer comes", async () => {
    for (const reply of [
      () => Promise.reject(new TypeError("socket closed")),
      async () => Response.json({ error: "oops" }, { status: 500 }),
      async () => created({ token: undefined }),
    ]) {
      answer.mockImplementation(reply);
      const error = await Promise.resolve(token.create(config)).catch((e) => e);
      expect(ResourceCreationUnknownError.is(error)).toBe(true);
      expect(error.message).toContain("its value is lost");
    }
  });

  it("fails when Sprites refuses the token", async () => {
    answer.mockResolvedValue(
      Response.json(
        { error: "token does not allow this request: token_mint_ttl" },
        { status: 403 },
      ),
    );
    const error = await Promise.resolve(token.create(config)).catch((e) => e);
    expect(ResourceCreationUnknownError.is(error)).toBe(false);
    expect(error.message).toContain("token_mint_ttl");
  });
});

it("revokes only this token, and accepts that it's gone", async () => {
  const key = { TokenId: "root:child", ExpiresAt: "2028-01-01T00:00:00Z" };
  answer.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await token.delete(key, {} as never);
  expect(decodeURIComponent(requests[0]!.call)).toBe(
    "DELETE /v1/tokens/root:child",
  );
  answer.mockResolvedValueOnce(
    Response.json({ error: "not found" }, { status: 404 }),
  );
  await token.delete(key, {} as never);
  // The client tries a rate-limited call twice.
  answer.mockImplementation(async () =>
    Response.json(
      { error: "slow down" },
      { status: 429, headers: { "Retry-After": "0" } },
    ),
  );
  await expect(token.delete(key, {} as never)).rejects.toBeInstanceOf(
    ResourceOperationPendingError,
  );
});

it("refuses only a replacement that the user asks for", () => {
  const reject = (requested?: true) =>
    (token as BaseResource).rejectChange!(config, config, {
      replace: true,
      requested,
    });
  expect(reject(true)).toContain("Change its Description instead");
  expect(reject()).toBeUndefined();
});
