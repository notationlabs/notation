import { expect, it } from "vitest";
import { api, describeE2e, runPrefix, useProject, versionIds } from "../e2e";
import { prepareWorker } from "./worker-cleanup";

describeE2e("Stateless WorkerScript", () => {
  const project = useProject({ state: false });

  async function prepare(name: string) {
    await prepareWorker(project, name);
    return async (text: string, owner = runPrefix) => {
      project.write(
        "code/index.mjs",
        `export default {fetch(){return new Response("${text}")}};`,
      );
      project.write(
        "infra/main.ts",
        `
        import {fs} from "@notation/std/stateless";
        import {workers} from "@notation/cloudflare/stateless";
        const code = new fs.File("code", {config:{filePath:"code/index.mjs"}});
        new workers.WorkerScript("api", {
          name:"${name}", owner:"${owner}", config:{CompatibilityDate:"2026-10-12"}, dependencies:{code}
        });
      `,
      );
      await project.notation("deploy");
    };
  }

  it("publishes only changed code and refuses a different owner", async () => {
    const name = `${project.scope}api`;
    const deploy = await prepare(name);
    await deploy("first");
    const initial = await versionIds(name);
    expect(initial).toHaveLength(1);
    await deploy("first");
    expect(await versionIds(name)).toEqual(initial);
    await deploy("second");
    const updated = await versionIds(name);
    expect(updated).toHaveLength(2);
    await expect(deploy("third", "other")).rejects.toThrow("Unowned Worker");
    expect(await versionIds(name)).toEqual(updated);
  });

  it("finishes an interrupted deployment that created only the tagged Worker", async () => {
    const name = `${project.scope}resume`;
    const deploy = await prepare(name);
    const created = await api("POST", "/workers/workers", {
      name,
      tags: [`notation:owner:${runPrefix}`],
    });
    expect(created.success).toBe(true);
    await deploy("recovered");
    const versions = await versionIds(name);
    expect(versions).toHaveLength(1);
    await deploy("recovered");
    expect(await versionIds(name)).toEqual(versions);
  });
});
