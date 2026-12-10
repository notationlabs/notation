import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceNotFoundError } from "@notation/resource";
import { WorkerSubdomain } from "src/resources/workers/worker-subdomain";
import { calls, fail, mockFetch, ok } from "../../mock-api";

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const WORKER_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/workers/workers/app--dev--api";

const worker = (enabled: boolean) => ({
  id: "w1",
  name: "app--dev--api",
  subdomain: { enabled, previews_enabled: enabled },
});

const notFound = () =>
  fail(404, 10007, "This Worker does not exist on your account.");

describe("WorkerSubdomain", () => {
  const subdomain = new WorkerSubdomain("worker:api:subdomain", {
    dependencies: {} as any,
  });
  const key = { AccountId: "acc", ScriptName: "app--dev--api" };

  it("turns on workers.dev and preview URLs, and reads the URL from the account's subdomain", async () => {
    mockFetch((call) =>
      call.url.endsWith("/workers/subdomain")
        ? ok({ subdomain: "team" })
        : ok(worker(true)),
    );

    await subdomain.create(key);
    expect(calls[0]).toMatchObject({ method: "PATCH", url: WORKER_URL });
    expect(JSON.parse(calls[0]!.body as string)).toEqual({
      subdomain: { enabled: true, previews_enabled: true },
    });
    await expect(subdomain.read!(key)).resolves.toEqual({
      ...key,
      Url: "https://app--dev--api.team.workers.dev",
    });
  });

  it("turns workers.dev off on delete, and leaves preview URLs as they are", async () => {
    mockFetch(() => ok(worker(false)));

    await subdomain.delete(key, {} as any);

    expect(calls[0]).toMatchObject({ method: "PATCH", url: WORKER_URL });
    expect(JSON.parse(calls[0]!.body as string)).toEqual({
      subdomain: { enabled: false },
    });
  });

  it("deletes without an error when the Worker is gone", async () => {
    mockFetch(notFound);

    await expect(subdomain.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("explains that the account has no workers.dev subdomain", async () => {
    mockFetch((call) =>
      call.url.endsWith("/workers/subdomain")
        ? fail(404, 10007, "not found")
        : ok(worker(true)),
    );

    const error = await subdomain.read!(key).catch((error) => error);
    expect(error.message).toContain(
      "The account acc has no workers.dev subdomain.",
    );
    expect(error.cause.message).toBe("not found");
  });

  it("fails with the API error for a 404 that Cloudflare can't route", async () => {
    mockFetch((call) =>
      call.url.endsWith("/workers/subdomain")
        ? fail(404, 7003, "Could not route")
        : ok(worker(true)),
    );

    await expect(subdomain.read!(key)).rejects.toThrow("Could not route");
  });

  it("reads a Worker that is not on workers.dev as not found", async () => {
    mockFetch(() => ok(worker(false)));

    await expect(subdomain.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("reads the subdomain of a missing Worker as not found", async () => {
    mockFetch(notFound);

    await expect(subdomain.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });
});
