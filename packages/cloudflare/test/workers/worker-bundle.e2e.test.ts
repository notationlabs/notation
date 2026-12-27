import { utimesSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { describeE2e, poll, useProject } from "../e2e";

describeE2e("worker()", () => {
  const project = useProject();

  /**
   * Sets each file's mtime a minute back. The CLI starts the build well
   * within a second of the write, and the build doesn't record its inputs
   * when an input has an mtime that close to its start, as the file may have
   * been modified during it.
   */
  function write(file: string, contents: string) {
    project.write(file, contents);
    const past = new Date(Date.now() - 60_000);
    utimesSync(path.join(project.root, file), past, past);
  }

  // A library in node_modules generates a router Worker from a route table.
  // The router hosts the rooms namespace, whose class the template exports.
  // It binds the counters namespace on the api Worker, and the api Worker
  // binds the router as a service. The library also declares a channel
  // Worker with a WorkerEntrypoint class, and adds it to the router with
  // addBindings(), so the router calls it over RPC.
  function writeProject(routes: Record<string, string>) {
    write(
      "node_modules/acme-router/package.json",
      JSON.stringify({
        name: "acme-router",
        type: "module",
        exports: "./index.js",
      }),
    );
    write(
      "node_modules/acme-router/index.js",
      `
      import { fileURLToPath } from "node:url";
      import { bundle } from "@notation/build/resources";
      import {
        addBindings,
        entrypointType,
        worker,
      } from "@notation/cloudflare/workers";

      export function router({ id, routes, bindings }) {
        const code = bundle({
          id,
          platform: "workerd",
          entry: fileURLToPath(new URL("./template.js", import.meta.url)),
          modules: {
            "virtual:routes": \`export default \${JSON.stringify(routes)};\`,
          },
        });
        return worker({ id, code, compatibilityDate: "2026-10-12", bindings });
      }

      export function channel({ id, into }) {
        const code = bundle({
          id,
          platform: "workerd",
          entry: fileURLToPath(new URL("./channel.js", import.meta.url)),
        });
        const channel = worker({
          id,
          code,
          compatibilityDate: "2026-10-12",
          bindings: () => ({ NAME: id }),
          entrypoint: entrypointType(),
          url: false,
        });
        addBindings(into, { CHANNEL: channel });
        return channel;
      }
      `,
    );
    write(
      "node_modules/acme-router/channel.js",
      `
      import { WorkerEntrypoint } from "cloudflare:workers";

      export default class Channel extends WorkerEntrypoint {
        async receive(body) {
          return { from: this.env.NAME, length: body.length };
        }
      }
      `,
    );
    write(
      "node_modules/acme-router/template.js",
      `
      import { DurableObject } from "cloudflare:workers";
      import routes from "virtual:routes";

      export class Room extends DurableObject {
        async join() {
          const count = ((await this.ctx.storage.get("count")) ?? 0) + 1;
          await this.ctx.storage.put("count", count);
          return count;
        }
      }

      export default {
        async fetch(request, env) {
          const { pathname } = new URL(request.url);
          if (pathname === "/count") {
            return new Response(String(await env.COUNTERS.getByName("one").increment()));
          }
          if (pathname === "/channel") {
            return Response.json(await env.CHANNEL.receive("hello"));
          }
          if (pathname === "/room") {
            return new Response(String(await env.ROOMS.getByName("lobby").join()));
          }
          const body = routes[pathname];
          return body === undefined
            ? new Response("not found", { status: 404 })
            : new Response(body);
        },
      };
      `,
    );
    write(
      "runtime/counter.ts",
      `
      import { DurableObject } from "cloudflare:workers";
      import { $durableObject } from "@notation/cloudflare/workers";

      export class Counter extends DurableObject {
        async increment() {
          const count = ((await this.ctx.storage.get("count")) ?? 0) + 1;
          await this.ctx.storage.put("count", count);
          return count;
        }
      }

      export const counters = $durableObject({ id: "counters", class: Counter });
      `,
    );
    write(
      "runtime/room.ts",
      `
      import { $durableObject } from "@notation/cloudflare/workers";

      // The router's template exports the class under this name.
      class Room {}

      export const rooms = $durableObject({ id: "rooms", class: Room });
      `,
    );
    write(
      "infra/router.ts",
      `
      import { channel, router as declareRouter } from "acme-router";
      import { counters } from "../runtime/counter";
      import { rooms } from "../runtime/room";

      export const router = declareRouter({
        id: "router",
        routes: ${JSON.stringify(routes)},
        bindings: () => ({ COUNTERS: counters, ROOMS: rooms }),
      });

      channel({ id: "channel", into: router });
      `,
    );
    write(
      "runtime/api.ts",
      `
      import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
      import { counters } from "./counter";
      import { router } from "../infra/router";
      export { Counter } from "./counter";

      export const worker = $worker({
        id: "api",
        compatibilityDate: "2026-10-12",
        bindings: () => ({ COUNTERS: counters, ROUTER: router }),
      });

      export default {
        async fetch(request, env) {
          return env.ROUTER.fetch(request);
        },
      } satisfies WorkerHandler<typeof worker>;
      `,
    );
    write("infra/main.ts", `import "./router";`);
  }

  let names: Record<"api" | "router", string>;

  it("deploys a Worker whose code a library generates, which hosts a namespace, binds one on another Worker, and calls a channel Worker over RPC", async () => {
    writeProject({ "/": "home" });
    await project.notation("deploy");
    const all = await project.workerNames();
    const nameOf = (id: string) =>
      all.find((name) => name.startsWith(`${project.scope}${id}-`))!;
    names = { api: nameOf("api"), router: nameOf("router") };

    expect(await poll(`${project.url(names.router)}/`)).toMatchObject({
      ok: true,
      body: "home",
    });
    expect(await poll(`${project.url(names.router)}/count`)).toMatchObject({
      ok: true,
      body: "1",
    });
    expect(await poll(`${project.url(names.router)}/room`)).toMatchObject({
      ok: true,
      body: "1",
    });
    const called = await poll(`${project.url(names.router)}/channel`);
    expect(called.ok).toBe(true);
    expect(JSON.parse(called.body ?? "")).toEqual({
      from: "channel",
      length: 5,
    });
    // The api Worker calls the router through its service binding.
    expect(await poll(`${project.url(names.api)}/`)).toMatchObject({
      ok: true,
      body: "home",
    });
  });

  it("records the files that the bundle read", () => {
    const inputs = JSON.parse(project.read("dist/.bundles/router/inputs.json"));
    expect(Object.keys(inputs.files)).toEqual(
      expect.arrayContaining([
        "node_modules/acme-router/package.json",
        "node_modules/acme-router/template.js",
      ]),
    );
  });

  it("plans an in-place update when the route table changes and keeps the namespace on deploy", async () => {
    writeProject({ "/": "home", "/about": "about" });

    const plan = JSON.parse(await project.notation(["plan", "--json"]));
    for (const id of ["bundle:router", "worker:router"]) {
      expect(plan.nodes).toContainEqual(
        expect.objectContaining({ id, decision: "update" }),
      );
    }

    await project.notation("deploy");

    expect(
      await poll(`${project.url(names.router)}/about`, {
        done: (fetched) => fetched.body === "about",
      }),
    ).toMatchObject({ ok: true, body: "about" });
    expect(await poll(`${project.url(names.router)}/room`)).toMatchObject({
      ok: true,
      body: "2",
    });
  });
});
