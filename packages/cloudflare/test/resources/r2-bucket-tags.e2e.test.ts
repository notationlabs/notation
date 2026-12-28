import { expect, it } from "vitest";
import { api, bucketsWithPrefix, describeE2e, useProject } from "../e2e";

describeE2e("R2BucketTags", () => {
  const project = useProject();
  const uploads = `${project.scope}uploads`;
  const theirs = `${project.scope}theirs`;
  const european = `${project.scope}eu`;

  // Values that Cloudflare could store in another form.
  const unusual = {
    z: " lead and trail ",
    "Équipe.x-1_": "Å ü! e\u0301",
    中文: "a\r\n\tb",
    K: "upper",
    k: "",
    10: "😀".repeat(1024),
    ["𝒜".repeat(256)]: "<&>\"'\\",
    constructor: "acme",
  };

  function writeProject({
    tags = { team: "platform" },
    withUploads = true,
    withTheirs = false,
    withEuropean = false,
  }: {
    tags?: object;
    withUploads?: boolean;
    withTheirs?: boolean;
    withEuropean?: boolean;
  } = {}) {
    const bucket = (id: string, name: string, jurisdiction = "default") =>
      `const ${id} = new r2.R2Bucket("bucket:${id}", { config: { BucketName: ${JSON.stringify(name)}, Jurisdiction: "${jurisdiction}", StorageClass: "Standard" } });`;
    const bucketTags = (id: string) =>
      `new r2.R2BucketTags("tags:${id}", { config: { Tags: ${JSON.stringify(tags)} }, dependencies: { bucket: ${id} } });`;
    project.write(
      "infra/main.ts",
      `
      import { r2 } from "@notation/cloudflare/resources";

      ${bucket("uploads", uploads)}
      ${bucket("theirs", theirs)}
      ${withUploads ? bucketTags("uploads") : ""}
      ${withTheirs ? bucketTags("theirs") : ""}
      ${withEuropean ? `${bucket("european", european, "eu")}\n${bucketTags("european")}` : ""}
      `,
    );
  }

  async function getTags(name: string) {
    const { errors, result } = await api<{ tags: Record<string, string> }>(
      "GET",
      `/tags?resource_type=r2_bucket&resource_id=${name}`,
    );
    expect(errors).toEqual([]);
    return result.tags;
  }

  async function setTags(name: string, tags: Record<string, string>) {
    const { errors } = await api("PUT", "/tags", {
      resource_type: "r2_bucket",
      resource_id: name,
      tags,
    });
    expect(errors).toEqual([]);
  }

  const deleteTags = (name: string) =>
    api("DELETE", `/tags?resource_type=r2_bucket&resource_id=${name}`);

  async function decisions(): Promise<Record<string, string>> {
    const plan = await project.plan();
    return Object.fromEntries(
      plan.nodes.map((node: { id: string; decision: string }) => [
        node.id,
        node.decision,
      ]),
    );
  }

  it("tags a new bucket, and then plans no change", async () => {
    writeProject({ tags: unusual });
    await project.notation("deploy");

    expect(await getTags(uploads)).toEqual(unusual);
    expect(await getTags(theirs)).toEqual({});
    expect(await decisions()).toEqual({
      "cloudflare:r2-bucket:bucket:uploads": "noop",
      "cloudflare:r2-bucket:bucket:theirs": "noop",
      "cloudflare:r2-bucket-tags:tags:uploads": "noop",
    });
  });

  it("replaces the tags in place", async () => {
    writeProject({ tags: { team: "platform", env: "prod" } });
    expect(await decisions()).toMatchObject({
      "cloudflare:r2-bucket-tags:tags:uploads": "update",
    });
    await project.notation("deploy");

    expect(await getTags(uploads)).toEqual({ team: "platform", env: "prod" });
  });

  it("tags the bucket again after the tags were deleted outside notation", async () => {
    expect((await deleteTags(uploads)).status).toBe(204);
    expect(await getTags(uploads)).toEqual({});

    await project.notation("deploy");

    expect(await getTags(uploads)).toEqual({ team: "platform", env: "prod" });
  });

  it("deletes the tags when the resource is removed, and sets them when it is added back", async () => {
    writeProject({ withUploads: false });
    await project.notation("deploy");
    expect(await getTags(uploads)).toEqual({});

    writeProject();
    await project.notation("deploy");
    expect(await getTags(uploads)).toEqual({ team: "platform" });
  });

  it("refuses a bucket outside the default jurisdiction, and doesn't create it", async () => {
    writeProject({ withEuropean: true });

    await expect(project.notation("deploy")).rejects.toThrow(
      /allows tags only for a bucket in the default jurisdiction/,
    );

    expect(
      (await bucketsWithPrefix(project.scope)).map(({ name }) => name),
    ).not.toContain(european);
  });

  it("doesn't take over tags that were set outside notation", async () => {
    // Cloudflare keeps the tags of a deleted bucket, and destroy doesn't
    // delete these.
    project.onCleanup(async () => {
      await deleteTags(theirs);
      expect(await getTags(theirs)).toEqual({});
    });
    await setTags(theirs, { theirs: "1" });
    writeProject({ withTheirs: true });

    await expect(project.notation("deploy")).rejects.toThrow(
      /already has tags/,
    );

    expect(await getTags(theirs)).toEqual({ theirs: "1" });
  });

  it("deletes the tags and the buckets on destroy", async () => {
    await project.notation("destroy");

    expect(await bucketsWithPrefix(project.scope)).toEqual([]);
    // Without this, a new bucket with the name would get the tags.
    expect(await getTags(uploads)).toEqual({});
  });
});
