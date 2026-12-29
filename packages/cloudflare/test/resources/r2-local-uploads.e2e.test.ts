import { expect, it } from "vitest";
import { api, bucketsWithPrefix, describeE2e, useProject } from "../e2e";

describeE2e("R2LocalUploads", () => {
  const project = useProject();
  const uploads = `${project.scope}uploads`;
  const theirs = `${project.scope}theirs`;
  const european = `${project.scope}eu`;

  function writeProject({
    withUploads = true,
    withTheirs = false,
    withEuropean = false,
  } = {}) {
    const bucket = (id: string, name: string, jurisdiction = "default") =>
      `const ${id} = new r2.R2Bucket("bucket:${id}", { config: { BucketName: ${JSON.stringify(name)}, Jurisdiction: "${jurisdiction}", StorageClass: "Standard" } });`;
    const local = (id: string) =>
      `new r2.R2LocalUploads("local:${id}", { config: {}, dependencies: { bucket: ${id} } });`;
    project.write(
      "infra/main.ts",
      `
      import { r2 } from "@notation/cloudflare/resources";

      ${bucket("uploads", uploads)}
      ${bucket("theirs", theirs)}
      ${withUploads ? local("uploads") : ""}
      ${withTheirs ? local("theirs") : ""}
      ${withEuropean ? `${bucket("european", european, "eu")}\n${local("european")}` : ""}
      `,
    );
  }

  const localUploads = (
    method: "GET" | "PUT",
    name: string,
    body?: { enabled: boolean },
  ) =>
    api<{ enabled: boolean }>(
      method,
      `/r2/buckets/${name}/local-uploads`,
      body,
    );

  const isOn = async (name: string) =>
    (await localUploads("GET", name)).result.enabled;

  async function decisions(): Promise<Record<string, string>> {
    const plan = await project.plan();
    return Object.fromEntries(
      plan.nodes.map((node: { id: string; decision: string }) => [
        node.id,
        node.decision,
      ]),
    );
  }

  it("turns local uploads on, and then plans no change", async () => {
    writeProject();
    await project.notation("deploy");

    expect(await isOn(uploads)).toBe(true);
    expect(await isOn(theirs)).toBe(false);
    expect(await decisions()).toEqual({
      "cloudflare:r2-bucket:bucket:uploads": "noop",
      "cloudflare:r2-bucket:bucket:theirs": "noop",
      "cloudflare:r2-local-uploads:local:uploads": "noop",
    });
  });

  it("turns them on again after they were turned off outside notation", async () => {
    const { errors } = await localUploads("PUT", uploads, { enabled: false });
    expect(errors).toEqual([]);

    await project.notation("deploy");

    expect(await isOn(uploads)).toBe(true);
  });

  it("turns them off when the resource is removed, and on when it is added back", async () => {
    writeProject({ withUploads: false });
    await project.notation("deploy");
    expect(await isOn(uploads)).toBe(false);

    writeProject();
    await project.notation("deploy");
    expect(await isOn(uploads)).toBe(true);
  });

  it("refuses a bucket outside the default jurisdiction, and doesn't create it", async () => {
    writeProject({ withEuropean: true });

    await expect(project.notation("deploy")).rejects.toThrow(
      /allows local uploads only for a bucket in the default jurisdiction/,
    );

    expect(
      (await bucketsWithPrefix(project.scope)).map(({ name }) => name),
    ).not.toContain(european);
  });

  it("doesn't take over local uploads that were turned on outside notation", async () => {
    const { errors } = await localUploads("PUT", theirs, { enabled: true });
    expect(errors).toEqual([]);
    writeProject({ withTheirs: true });

    await expect(project.notation("deploy")).rejects.toThrow(
      /already has local uploads on/,
    );

    expect(await isOn(theirs)).toBe(true);
  });

  it("deletes the buckets on destroy", async () => {
    await project.notation("destroy");

    expect(await bucketsWithPrefix(project.scope)).toEqual([]);
  });
});
