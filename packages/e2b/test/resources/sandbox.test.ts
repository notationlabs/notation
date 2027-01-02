import { ResourceNotFoundError } from "@notation/resource";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sandboxes } from "src/resources";

const key = { SandboxID: "sbx1" };
const config = { TemplateID: "base", Timeout: 3600 };
const fetchMock = vi.fn<typeof fetch>();
const sandbox = new sandboxes.Sandbox("sandbox:agent", { config });

const requests = () =>
  fetchMock.mock.calls.map(([input, init]) => {
    const request = new Request(input, init);
    return `${request.method} ${new URL(request.url).pathname}`;
  });

beforeEach(() => {
  vi.stubEnv("E2B_API_KEY", "test");
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

it("starts the running time again only if Timeout changes", async () => {
  fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
  const params = { ...config, PausedRetentionSeconds: 7200 };
  const update = (patch: object) =>
    sandbox.update!(
      key,
      patch as never,
      params,
      {} as never,
      undefined as never,
    );

  await update({ PausedRetentionSeconds: 7200 });
  expect(requests()).toEqual(["PUT /sandboxes/sbx1/paused-retention"]);

  fetchMock.mockClear();
  await update({ Timeout: 3600 });
  expect(requests()).toEqual(["POST /sandboxes/sbx1/timeout"]);
});

it("takes an expired sandbox for missing", async () => {
  fetchMock.mockImplementation(async () =>
    Response.json({ code: 404, message: "not found" }, { status: 404 }),
  );
  await expect(sandbox.read!(key)).rejects.toThrow(ResourceNotFoundError);
});
