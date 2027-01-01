import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { WebAnalyticsSite } from "src/resources/web-analytics";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over a
// site before it calls the resource's `create`.

const scope = { app: "shop", stage: "dev" };

type Site = {
  site_tag: string;
  auto_install: boolean;
  ruleset?: { zone_tag: string };
};

let runtime: NodeDurableRuntime;
/** The sites of the fake account, by tag. */
let sites: Map<string, Site>;
/** Whether a create returns the newest site instead of making one. */
let createReturnsExisting: boolean;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  sites = new Map();
  createReturnsExisting = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const { pathname, searchParams } = new URL(url);
    const tag = pathname.split("/rum/site_info")[1]!.slice(1);
    // Pages of one site, to check that create reads every page.
    if (tag === "list") {
      const all = [...sites.values()];
      const page = Number(searchParams.get("page"));
      return Response.json({
        success: true,
        errors: [],
        result: all.slice(page - 1, page),
        result_info: { page, total_pages: all.length },
      });
    }
    if (tag && !sites.has(tag)) return fail(404, 10000, "notFound");
    if (method === "POST" && createReturnsExisting) {
      return ok([...sites.values()].at(-1));
    }
    if (method === "POST" || method === "PUT") {
      const { zone_tag, auto_install } = JSON.parse(body as string);
      const site: Site = {
        site_tag: tag || `site-${sites.size + 1}`,
        auto_install,
        ...(zone_tag && { ruleset: { zone_tag } }),
      };
      sites.set(site.site_tag, site);
      return ok(site);
    }
    const site = sites.get(tag);
    if (method === "DELETE") sites.delete(tag);
    return ok(site);
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Config = { Host?: string; ZoneTag?: string; AutoInstall?: boolean };

async function run(workflowId: "deploy" | "destroy", config: Config) {
  const { resources } = await collectResourceGraph(
    () => {
      new WebAnalyticsSite("site:shop", { config });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([WebAnalyticsSite]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({
        ...options,
        workflowId,
        params: { approval: "all" },
      }));
}

const sent = (method: string) =>
  calls
    .filter((call) => call.method === method)
    .map((call) => JSON.parse(call.body as string));

const theirs = (site_tag: string, zone_tag: string): Site => ({
  site_tag,
  auto_install: true,
  ruleset: { zone_tag },
});

it("creates the site of a zone, updates it in place and deletes it", async () => {
  sites.set("theirs", theirs("theirs", "zone-2"));

  await run("deploy", { ZoneTag: "zone-1", AutoInstall: true });
  await run("deploy", { ZoneTag: "zone-1" });

  expect(sent("POST")).toEqual([{ zone_tag: "zone-1", auto_install: true }]);
  expect(sent("PUT")).toEqual([{ zone_tag: "zone-1", auto_install: false }]);

  await run("destroy", { ZoneTag: "zone-1" });
  expect([...sites.keys()]).toEqual(["theirs"]);
});

it("doesn't take over a site of the zone that it didn't create", async () => {
  sites.set("other", theirs("other", "zone-2"));
  sites.set("theirs", theirs("theirs", "zone-1"));

  await expect(run("deploy", { ZoneTag: "zone-1" })).rejects.toThrow(
    "already has this Web Analytics site, with the site tag theirs",
  );
  await run("destroy", { ZoneTag: "zone-1" });

  expect(sent("POST")).toEqual([]);
  expect([...sites.keys()]).toEqual(["other", "theirs"]);
});

it.each([{ ZoneTag: "zone-1" }, { Host: "shop.example.com" }])(
  "doesn't keep an existing site that create returns for %o",
  async (config) => {
    sites.set("theirs", { site_tag: "theirs", auto_install: true });
    createReturnsExisting = true;

    await expect(run("deploy", config)).rejects.toThrow(
      "already has this Web Analytics site, with the site tag theirs",
    );
    await run("destroy", config);

    expect([...sites.keys()]).toEqual(["theirs"]);
  },
);

it.each([{ ZoneTag: "zone-2" }, { Host: "shop.example.com" }])(
  "refuses to replace the site of a zone with %o",
  async (config) => {
    await run("deploy", { ZoneTag: "zone-1" });

    await expect(run("deploy", config)).rejects.toThrow(
      "can't change its zone",
    );

    expect([...sites.keys()]).toEqual(["site-1"]);
  },
);

it("refuses to replace the site of a host with one of a zone", async () => {
  await run("deploy", { Host: "shop.example.com" });

  await expect(run("deploy", { ZoneTag: "zone-1" })).rejects.toThrow(
    "can't change its zone",
  );

  expect([...sites.keys()]).toEqual(["site-1"]);
});

it.each([
  [{}, "needs either Host"],
  [{ Host: "shop.example.com", ZoneTag: "zone-1" }, "needs either Host"],
  [
    { Host: "shop.example.com", AutoInstall: true },
    "AutoInstall needs ZoneTag",
  ],
  [{ Host: "Shop.example.com" }, "Host must be a lowercase hostname"],
  [{ Host: "*.example.com" }, "Host must be a lowercase hostname"],
])("refuses the config %o", async (config, message) => {
  await expect(run("deploy", config)).rejects.toThrow(message);
  expect(sent("POST")).toEqual([]);
});
