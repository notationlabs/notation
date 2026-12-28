import { expect, it } from "vitest";
import { api, bucketsWithPrefix, describeE2e, useProject } from "../e2e";

describeE2e("R2Catalog", () => {
  const project = useProject();
  const lake = `${project.scope}lake`;
  const theirs = `${project.scope}theirs`;
  const european = `${project.scope}eu`;

  function writeProject({
    withLake = true,
    withTheirs = false,
    withEuropean = false,
  } = {}) {
    const bucket = (id: string, name: string, jurisdiction = "default") =>
      `const ${id} = new r2.R2Bucket("bucket:${id}", { config: { BucketName: ${JSON.stringify(name)}, Jurisdiction: "${jurisdiction}", StorageClass: "Standard" } });`;
    const catalog = (id: string) =>
      `new r2.R2Catalog("catalog:${id}", { config: {}, dependencies: { bucket: ${id} } });`;
    project.write(
      "infra/main.ts",
      `
      import { r2 } from "@notation/cloudflare/resources";

      ${bucket("lake", lake)}
      ${bucket("theirs", theirs)}
      ${withLake ? catalog("lake") : ""}
      ${withTheirs ? catalog("theirs") : ""}
      ${withEuropean ? `${bucket("european", european, "eu")}\n${catalog("european")}` : ""}
      `,
    );
  }

  const send = (name: string, action: "enable" | "disable" | "delete") =>
    api("POST", `/basin-catalog/${name}/${action}`);

  /** The catalog's ID and status, or `undefined` if the bucket has none. */
  async function catalogOf(name: string) {
    const { status, errors, result } = await api<{
      id: string;
      status: string;
    }>("GET", `/basin-catalog/${name}`);
    if (status === 404 && errors[0]?.code === 40401) return undefined;
    expect(errors).toEqual([]);
    return { id: result.id, status: result.status };
  }

  async function decisions(): Promise<Record<string, string>> {
    const plan = await project.plan();
    return Object.fromEntries(
      plan.nodes.map((node: { id: string; decision: string }) => [
        node.id,
        node.decision,
      ]),
    );
  }

  it("enables the catalog of a new bucket, and then plans no change", async () => {
    writeProject();
    await project.notation("deploy");

    expect(await catalogOf(lake)).toMatchObject({ status: "active" });
    expect(await catalogOf(theirs)).toBeUndefined();
    expect(await decisions()).toEqual({
      "cloudflare:r2-bucket:bucket:lake": "noop",
      "cloudflare:r2-bucket:bucket:theirs": "noop",
      "cloudflare:r2-catalog:catalog:lake": "noop",
    });
  });

  it("enables the catalog again after it was disabled outside notation", async () => {
    const before = await catalogOf(lake);
    expect((await send(lake, "disable")).status).toBe(204);
    expect(await catalogOf(lake)).toEqual({ ...before, status: "inactive" });

    await project.notation("deploy");

    expect(await catalogOf(lake)).toEqual(before);
  });

  it("creates the catalog again after it was deleted outside notation", async () => {
    const before = await catalogOf(lake);
    expect((await send(lake, "delete")).status).toBe(204);

    await project.notation("deploy");

    const after = await catalogOf(lake);
    expect(after?.status).toBe("active");
    expect(after?.id).not.toBe(before?.id);
  });

  it("refuses a bucket outside the default and fedramp jurisdictions, and doesn't create it", async () => {
    writeProject({ withEuropean: true });

    await expect(project.notation("deploy")).rejects.toThrow(
      /allows a catalog only for a bucket in the default or fedramp jurisdiction/,
    );

    expect(
      (await bucketsWithPrefix(project.scope)).map(({ name }) => name),
    ).not.toContain(european);
  });

  it("doesn't take over a catalog that was enabled outside notation", async () => {
    // The catalog would outlive its bucket, so it is deleted by itself. The
    // cleanup finds none unless the test failed.
    project.onCleanup(async () => {
      const { status } = await send(theirs, "delete");
      expect([204, 404]).toContain(status);
    });
    expect((await send(theirs, "enable")).errors).toEqual([]);
    const before = await catalogOf(theirs);
    writeProject({ withTheirs: true });

    await expect(project.notation("deploy")).rejects.toThrow(
      /already has a catalog/,
    );

    expect(await catalogOf(theirs)).toEqual(before);
    expect((await send(theirs, "delete")).status).toBe(204);
  });

  it("deletes the catalog when the resource is removed, and keeps the bucket", async () => {
    writeProject({ withLake: false });
    await project.notation("deploy");

    expect(await catalogOf(lake)).toBeUndefined();
    expect(
      (await bucketsWithPrefix(project.scope)).map(({ name }) => name),
    ).toContain(lake);
  });

  it("deletes the catalog and the buckets on destroy", async () => {
    writeProject();
    await project.notation("deploy");
    expect(await catalogOf(lake)).toMatchObject({ status: "active" });

    await project.notation("destroy");

    expect(await catalogOf(lake)).toBeUndefined();
    expect(await bucketsWithPrefix(project.scope)).toEqual([]);
  });
});
