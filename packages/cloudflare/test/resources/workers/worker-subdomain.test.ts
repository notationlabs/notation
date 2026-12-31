import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decideDriftAction } from "@notation/reconciler";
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

  it("can disable preview URLs and detects a change to that setting", async () => {
    mockFetch((call) =>
      call.url.endsWith("/workers/subdomain")
        ? ok({ subdomain: "team" })
        : ok(worker(true)),
    );
    const params = { ...key, PreviewsEnabled: false };
    await subdomain.create(params);
    expect(JSON.parse(calls[0].body as string).subdomain.previews_enabled).toBe(
      false,
    );
    const live = await subdomain.read!(key, undefined, params);
    expect(live).toMatchObject({ PreviewsEnabled: true });
    await subdomain.update!(key, params, params, {
      ...key,
      Url: "https://app--dev--api.team.workers.dev",
      PreviewsEnabled: true,
    });
    expect(
      JSON.parse(calls.at(-1)!.body as string).subdomain.previews_enabled,
    ).toBe(false);
  });

  it("ignores the old preview setting for 4 seconds after an update", () => {
    const check = (readAt: number) =>
      decideDriftAction({
        resource: subdomain,
        params: { PreviewsEnabled: false },
        recentUpdates: { PreviewsEnabled: { previous: true, at: 0 } },
        driftRead: {
          kind: "present",
          output: { PreviewsEnabled: true },
          invalidFields: [],
          readAt,
        },
      });

    expect(check(3_999)).toEqual({
      decision: "noop",
      ignoredDrift: ["PreviewsEnabled"],
    });
    expect(check(4_000)).toMatchObject({ decision: "drift-update" });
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
