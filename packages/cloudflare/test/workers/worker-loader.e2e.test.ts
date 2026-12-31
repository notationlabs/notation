/**
 * @module-tag paid
 */
import { expect, it } from "vitest";
import { describeE2e, poll, useProject } from "../e2e";

describeE2e("$worker with a Worker Loader", () => {
  const project = useProject();

  it("runs a module through the binding", async () => {
    project.write(
      "runtime/api.ts",
      `
      import { $worker, workerLoader, type WorkerHandler } from "@notation/cloudflare/workers";

      export const worker = $worker({
        id: "api",
        compatibilityDate: "2026-10-12",
        bindings: () => ({ LOADER: workerLoader() }),
      });

      export default {
        async fetch(request, env) {
          const loaded = env.LOADER.get("e2e-loader", () => ({
            compatibilityDate: "2026-10-12",
            mainModule: "entry.js",
            modules: {
              "entry.js": 'import lib from "./lib.js"; export default { fetch() { return new Response("loaded " + lib); } };',
              "lib.js": 'export default "lib";',
            },
            globalOutbound: null,
            env: {},
          }));
          return loaded.getEntrypoint().fetch(request);
        },
      } satisfies WorkerHandler<typeof worker>;
    `,
    );
    project.write("infra/main.ts", `import "../runtime/api";`);
    await project.notation("deploy");
    const [workerName] = await project.workerNames();

    expect(await poll(project.url(workerName!))).toMatchObject({
      ok: true,
      body: "loaded lib",
    });
  });
});
