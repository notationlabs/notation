import { statelessRun } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { secrets, sources } from "src/stateless";

const address = {
  projectId: "project",
  environment: "prod",
  path: "orders/",
  key: "STATE_TOKEN",
};
const scope = { app: "orders", stage: "dev" };
const stored = {
  id: "secret-id",
  version: 1,
  secretKey: address.key,
  secretValue: "generated-token",
};
const missing = () =>
  Response.json(
    { message: "Secret with name 'STATE_TOKEN' not found" },
    { status: 404 },
  );
const api = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("INFISICAL_TOKEN", "test-identity");
  vi.stubEnv("INFISICAL_DOMAIN", "https://vault.example/api");
  vi.stubGlobal("fetch", api);
});

afterEach(() => {
  api.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function deploy(initialValue: () => string) {
  const { resources } = await collectResourceGraph(
    () => {
      const token = new secrets.Secret("token", { config: address });
      token.contribute({ initialValue });
    },
    { mode: "stateless" },
  );
  const events: unknown[] = [];
  await statelessRun(scope).deploy(resources, (event) => {
    events.push(event);
  });
  expect(JSON.stringify([events, resources[0]?.output])).not.toContain(
    stored.secretValue,
  );
}

it("creates once, verifies the shared secret and reads it in a separate run", async () => {
  api
    .mockResolvedValueOnce(missing())
    .mockImplementation(async () => Response.json({ secret: stored }));
  const generate = vi.fn(() => stored.secretValue);
  await deploy(generate);
  await deploy(generate);
  const reader = new sources.Secret("reader", { config: address });
  expect(await statelessRun(scope).credential(reader.credentials.value)).toBe(
    stored.secretValue,
  );
  expect(generate).toHaveBeenCalledTimes(1);
  const writes = api.mock.calls.filter(
    ([, options]) => options?.method !== "GET",
  );
  expect(writes).toHaveLength(1);
  const [url, options] = writes[0]!;
  expect(String(url)).toBe("https://vault.example/api/v4/secrets/STATE_TOKEN");
  expect(options?.method).toBe("POST");
  expect(JSON.parse(String(options?.body))).toEqual({
    projectId: "project",
    environment: "prod",
    secretPath: "/orders",
    type: "shared",
    secretValue: stored.secretValue,
  });
});

it("reuses an imported value instead of shadowing it", async () => {
  api.mockImplementation(async (url, options) => {
    expect(options?.method).toBe("GET");
    expect(new URL(String(url)).searchParams.get("includeImports")).toBe(
      "true",
    );
    return Response.json({ secret: stored });
  });
  const generate = vi.fn(() => "replacement");
  await deploy(generate);
  expect(generate).not.toHaveBeenCalled();
});

it.each([
  [403, { message: "Forbidden" }],
  [404, { message: "Folder not found" }],
  [200, { secret: { ...stored, secretValueHidden: true } }],
  [200, { secret: { ...stored, secretValue: "" } }],
] as const)(
  "never generates on an unreadable destination (%i)",
  async (status, body) => {
    api.mockImplementation(async () => Response.json(body, { status }));
    const generate = vi.fn(() => "replacement");
    await expect(deploy(generate)).rejects.toThrow();
    expect(generate).not.toHaveBeenCalled();
    expect(
      api.mock.calls.every(([, options]) => options?.method === "GET"),
    ).toBe(true);
  },
);

it("stops for approval and reuses the approved value when retried", async () => {
  api
    .mockResolvedValueOnce(missing())
    .mockResolvedValueOnce(Response.json({ approval: { id: "pending" } }));
  const generate = vi.fn(() => stored.secretValue);
  await expect(deploy(generate)).rejects.toThrow(/Approve the creation/);
  expect(api).toHaveBeenCalledTimes(2);
  api.mockImplementation(async () => Response.json({ secret: stored }));
  await deploy(generate);
  expect(generate).toHaveBeenCalledTimes(1);
});

it("does not retry a failed create or expose the submitted value", async () => {
  api
    .mockResolvedValueOnce(missing())
    .mockResolvedValueOnce(
      Response.json(
        { message: `Conflict: ${stored.secretValue}` },
        { status: 409 },
      ),
    );
  const error = await deploy(() => stored.secretValue).catch((error) => error);
  expect(error.message).toContain("409");
  expect(error.message + JSON.stringify(error)).not.toContain(
    stored.secretValue,
  );
  expect(api).toHaveBeenCalledTimes(2);
});

it("refuses a different secret on read-back", async () => {
  api
    .mockResolvedValueOnce(missing())
    .mockResolvedValueOnce(Response.json({ secret: stored }))
    .mockResolvedValueOnce(
      Response.json({ secret: { ...stored, id: "other" } }),
    );
  await expect(deploy(() => stored.secretValue)).rejects.toThrow(
    /Could not verify/,
  );
});

it("treats equivalent folder paths as the same destination", async () => {
  await expect(
    collectResourceGraph(
      () => {
        for (const [id, path] of [
          ["first", "orders/"],
          ["second", "/orders"],
        ] as const) {
          new secrets.Secret(id, {
            config: {
              ...address,
              path,
              initialValue: () => stored.secretValue,
            },
          });
        }
      },
      { mode: "stateless" },
    ),
  ).rejects.toThrow(/Multiple writers/);
  expect(api).not.toHaveBeenCalled();
});
