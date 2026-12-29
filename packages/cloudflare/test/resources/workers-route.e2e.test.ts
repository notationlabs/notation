import { rmSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { matchError } from "@notation/blueprints-core";
import { DNS } from "@notation/blueprints-cloudflare/dns";
import { apiToken } from "src/api/client";
import { workers } from "src/api/workers";
import { workersRouting } from "src/api/workers-routing";
import { accountId, describeE2e, runPrefix, useProject } from "../e2e";

// A zone in the test account. The tests use names under it that start with
// `runPrefix`, and leave every other name alone.
const zoneName = process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME!;
const zone_id = process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID!;
const describeWithZone = zoneName && zone_id ? describeE2e : describe.skip;

const dns = new DNS({ token: apiToken });

// The token needs Workers Routes: Edit and DNS: Edit for the zone.
describeWithZone("WorkersRoute", () => {
  const project = useProject();
  const host = `${runPrefix}-route.${zoneName}`;

  type RouteConfig = { Pattern: string; Script?: string };

  /** Writes a project with `routes` and the Workers that they name. */
  function writeProject(routes: Record<string, RouteConfig>) {
    const ids = new Set(
      Object.values(routes).flatMap(({ Script }) => Script ?? []),
    );
    // Deploy creates each Worker in runtime/, also when no route uses it.
    rmSync(path.join(project.root, "runtime"), {
      recursive: true,
      force: true,
    });
    for (const id of ids) {
      project.write(
        `runtime/${id}.ts`,
        `
        import { $worker } from "@notation/cloudflare/workers";

        export const ${id} = $worker({ id: "${id}", compatibilityDate: "2026-10-12", url: false });

        export default { fetch: () => new Response("${id}") };
        `,
      );
    }
    const declarations = Object.entries(routes).map(
      ([id, { Pattern, Script }]) =>
        `new workersRouting.WorkersRoute("${id}", {
          config: { ZoneId: "${zone_id}", Pattern: "${Pattern}", Script: ${Script ? `${Script}.scriptName` : "undefined"} },
        });`,
    );
    project.write(
      "infra/main.ts",
      `
      import { workersRouting } from "@notation/cloudflare/resources";
      ${[...ids].map((id) => `import { ${id} } from "../runtime/${id}";`).join("\n")}

      ${declarations.join("\n")}
      `,
    );
  }

  /** The routes of this run, by pattern. */
  async function routes() {
    const all = await workersRouting.listRoutes({ zone_id });
    return Object.fromEntries(
      all
        .filter((route) => route.pattern?.includes(runPrefix))
        .map((route) => [route.pattern!, route]),
    );
  }

  async function deleteRoute(route_id: string) {
    await workersRouting.deleteRoute({ zone_id, route_id });
  }

  async function scriptName(id: string): Promise<string> {
    const names = await project.workerNames();
    const name = names.find((name) => name.includes(`--${id}-`));
    if (!name) throw new Error(`Deploy made no Worker ${id}`);
    return name;
  }

  const answer = (path: string) =>
    fetch(`https://${host}${path}`).then((r) => r.text(), String);

  const api = { Pattern: `${host}/api/*`, Script: "one" };
  // A route that the tests create outside notation.
  const taken = `${host}/taken/*`;
  const quiet = { Pattern: `${host}/api/quiet/*` };

  beforeAll(async () => {
    // Runs last, after destroy and the tests' own cleanups.
    project.onCleanup(async () => {
      const left = Object.values(await routes());
      if (left.length > 0) {
        throw new Error(
          `The run left these routes: ${left.map(({ id, pattern }) => `${pattern} (${id})`).join(", ")}`,
        );
      }
    });

    // Creating this route first also makes a token without the permission fail
    // here, before any deploy.
    const { id } = await workersRouting.createRoute({
      zone_id,
      pattern: taken,
    });
    project.onCleanup(() => deleteRoute(id));

    // 100:: is a discard address. The record only makes Cloudflare's proxy
    // answer for the host name, so that requests reach the route.
    const record = await dns.createRecord({
      zone_id,
      name: host,
      type: "AAAA",
      content: "100::",
      proxied: true,
      ttl: 1,
    });
    project.onCleanup(async () => {
      await dns.deleteRecord({ zone_id, dns_record_id: record.id });
    });
  });

  it("creates a route to a Worker, and one without a Worker", async () => {
    writeProject({ "route:api": api, "route:quiet": quiet });
    await project.notation("deploy");

    const created = await routes();
    expect(created[api.Pattern]?.script).toBe(await scriptName("one"));
    expect(created[quiet.Pattern]).toMatchObject({ script: null });
  });

  it("sends the requests that match the pattern to the Worker", async () => {
    await expect
      .poll(() => answer("/api/a?b=c"), { timeout: 60_000, interval: 2_000 })
      .toBe("one");
    // The more specific route without a Worker keeps `one` away from its URLs.
    await expect
      .poll(() => answer("/api/quiet/a"), {
        timeout: 60_000,
        interval: 2_000,
      })
      .not.toBe("one");
  });

  it("changes nothing on the next deploy", async () => {
    const before = await routes();

    const plan = await project.plan();
    for (const id of [
      "cloudflare:workers-route:route:api",
      "cloudflare:workers-route:route:quiet",
    ]) {
      expect(plan.nodes).toContainEqual(
        expect.objectContaining({ id, decision: "noop" }),
      );
    }
    await project.notation("deploy");
    expect(await routes()).toEqual(before);
  });

  it("removes a Worker that was added outside notation to a route without one", async () => {
    const { id } = (await routes())[quiet.Pattern]!;
    await workersRouting.replaceRoute({
      zone_id,
      route_id: id,
      pattern: quiet.Pattern,
      script: await scriptName("one"),
    });

    await project.notation("deploy");

    expect((await routes())[quiet.Pattern]).toMatchObject({ id, script: null });
  });

  // Cloudflare deletes a Worker's routes with the Worker, so this also shows
  // that deploy moves the route to `two` before it deletes `one`.
  it("changes the pattern and the Worker in place, and deletes the old Worker", async () => {
    const { id } = (await routes())[api.Pattern]!;
    const Pattern = `${host}/v2/*`;
    writeProject({
      "route:api": { Pattern, Script: "two" },
      "route:quiet": quiet,
    });
    await project.notation("deploy");

    const updated = await routes();
    expect(updated[api.Pattern]).toBeUndefined();
    expect(updated[Pattern]).toMatchObject({
      id,
      script: await scriptName("two"),
    });
    expect(await project.workerNames()).toEqual([await scriptName("two")]);
  });

  it("removes the Worker from a route in place, and deletes the Worker", async () => {
    const Pattern = `${host}/v2/*`;
    const { id } = (await routes())[Pattern]!;
    writeProject({ "route:api": { Pattern }, "route:quiet": quiet });
    await project.notation("deploy");

    const updated = (await routes())[Pattern];
    expect(updated).toMatchObject({ id, script: null });
    expect(await project.workerNames()).toEqual([]);
  });

  it("creates a route again that was deleted outside notation", async () => {
    writeProject({ "route:api": api });
    await project.notation("deploy");
    const { id } = (await routes())[api.Pattern]!;
    await deleteRoute(id);

    await project.notation("deploy");

    const again = (await routes())[api.Pattern];
    expect(again?.script).toBe(await scriptName("one"));
    expect(again?.id).not.toBe(id);
  });

  it("creates a Worker and its route again after the Worker was deleted outside notation", async () => {
    await workers.deleteWorker({
      account_id: accountId,
      worker_id: await scriptName("one"),
    });
    expect((await routes())[api.Pattern]).toBeUndefined();

    await project.notation("deploy");

    expect((await routes())[api.Pattern]?.script).toBe(await scriptName("one"));
  });

  it("fails to deploy a pattern that another route has, and leaves that route", async () => {
    const before = (await routes())[taken];
    writeProject({
      "route:api": api,
      "route:taken": { Pattern: taken, Script: "one" },
    });
    await expect(project.notation("deploy")).rejects.toThrow(
      `already has a route with the pattern ${taken}`,
    );
    expect(before).toBeDefined();
    expect((await routes())[taken]).toEqual(before);
  });

  it("fails to change a route to a pattern that another route has", async () => {
    const before = await routes();
    writeProject({ "route:api": { Pattern: taken, Script: "one" } });

    await expect(project.notation("deploy")).rejects.toThrow(
      `already has a route with the pattern ${taken}`,
    );
    expect(await routes()).toEqual(before);
  });

  it("deletes its own route on destroy, and no other route", async () => {
    const { id } = (await routes())[api.Pattern]!;

    await project.notation("destroy");

    expect(Object.keys(await routes())).toEqual([taken]);
    const error = await workersRouting
      .getRoute({ zone_id, route_id: id })
      .catch((e) => e);
    expect(matchError(error, workersRouting.getRoute)?.kind).toBe("not found");
  });
});
