import { ResourceNotFoundError } from "@notation/resource";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sandboxes } from "src/resources";

const key = { SandboxId: "sb1" };
const fetchMock = vi.fn<typeof fetch>();
const sandbox = new sandboxes.Sandbox("sandbox:agent", {
  config: {
    AutoStopInterval: 30,
    AutoArchiveInterval: 0,
    AutoDeleteInterval: -1,
  },
});

const answer = (state: string) =>
  fetchMock.mockImplementation(async () =>
    Response.json({ id: key.SandboxId, state, labels: {}, public: false }),
  );

beforeEach(() => {
  vi.stubEnv("DAYTONA_API_KEY", "test");
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

it("accepts a sandbox that has stopped by itself", async () => {
  answer("stopped");
  await expect(sandbox.read!(key)).resolves.toMatchObject(key);
});

it("takes a destroyed sandbox for missing", async () => {
  answer("destroyed");
  await expect(sandbox.read!(key)).rejects.toThrow(ResourceNotFoundError);
});

it("fails if the sandbox couldn't be built", async () => {
  answer("build_failed");
  await expect(sandbox.read!(key, {} as never)).rejects.toThrow("build_failed");
});
