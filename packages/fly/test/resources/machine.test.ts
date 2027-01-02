import { hideSensitive, ResourceNotFoundError } from "@notation/resource";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { machines } from "src/resources";

const key = { AppName: "web", MachineId: "148e" };
const fetchMock = vi.fn<typeof fetch>();
const machine = new machines.Machine("machine:web", {
  config: { AppName: "web", Config: { image: "nginx" } },
});

const answer = (state: string) =>
  fetchMock.mockImplementation(async () =>
    Response.json({ id: key.MachineId, state, config: { dns: {} } }),
  );

beforeEach(() => {
  vi.stubEnv("FLY_API_TOKEN", "test");
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

it("leaves out the config, to which Fly.io adds its own settings", async () => {
  answer("started");
  await expect(machine.read!(key)).resolves.toEqual(key);
});

it("takes a destroyed Machine for missing", async () => {
  answer("destroyed");
  await expect(machine.read!(key)).rejects.toThrow(ResourceNotFoundError);
});

it.each([
  ["takes a Machine for missing if the token can see its app", 200, true],
  ["fails if the token might not see the app", 404, false],
])("%s", async (_name, status, isMissing) => {
  fetchMock.mockImplementation(async (input, init) =>
    new URL(new Request(input, init).url).pathname.endsWith("/machines")
      ? Response.json(status === 200 ? [] : { error: "not found" }, { status })
      : Response.json({ error: "not found" }, { status: 404 }),
  );
  const missing = (error: unknown) => ResourceNotFoundError.is(error);
  const read = machine.read!(key).catch(missing);
  await expect(read).resolves.toBe(isMissing);
});

it("fails if the Machine can't start", async () => {
  answer("failed");
  await expect(machine.read!(key, {} as never)).rejects.toThrow("failed");
});

it("deletes a Machine that runs", async () => {
  answer("started");
  await machine.delete!(key, {} as never, undefined as never).catch(() => {});
  const requests = fetchMock.mock.calls.map(([input, init]) => {
    const request = new Request(input, init);
    return `${request.method} ${new URL(request.url).search}`;
  });
  expect(requests).toContain("DELETE ?force=true");
});

it("hides variables, files and headers inside the config", () => {
  const headers = [{ name: "A", values: ["s3cret-header"] }];
  const Config = {
    image: "nginx",
    env: { KEY: "s3cret-env" },
    files: [{ guest_path: "/key", raw_value: "s3cret-file" }],
    processes: [{ env: { KEY: "s3cret-process" } }],
    checks: { web: { headers } },
    containers: [
      {
        env: { KEY: "s3cret-container" },
        files: [{ guest_path: "/key", raw_value: "s3cret-container-file" }],
        healthchecks: [{ http: { headers } }],
      },
    ],
    services: [
      {
        checks: [{ headers }],
        ports: [
          { http_options: { response: { headers: { A: "s3cret-response" } } } },
        ],
      },
    ],
  };
  const hidden = hideSensitive(
    { qualifiedId: "machine:web", schema: machines.Machine.schema },
    { Config },
  );
  expect(JSON.stringify(hidden)).not.toContain("s3cret");
  expect(JSON.stringify(hidden)).toContain("nginx");
});
