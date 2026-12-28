import { expect, it } from "vitest";
import { api, describeE2e, databasesWithPrefix, useProject } from "../e2e";

describeE2e("D1DatabaseTags", () => {
  const project = useProject();
  const names = {
    orders: `${project.scope}orders`,
    theirs: `${project.scope}theirs`,
    // Cloudflare tags a database in a jurisdiction like any other.
    european: `${project.scope}eu`,
  };
  type Id = keyof typeof names;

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

  /** Declares the three databases, and tags each one that has tags in `tags`. */
  function writeProject(tags: Partial<Record<Id, object>>) {
    const database = (id: string, name: string) => {
      const config = {
        DatabaseName: name,
        ...(id === "european" && { Jurisdiction: "eu" }),
      };
      return `const ${id} = new d1.D1Database("database:${id}", { config: ${JSON.stringify(config)} });`;
    };
    project.write(
      "infra/main.ts",
      `
      import { d1 } from "@notation/cloudflare/resources";

      ${Object.entries(names)
        .map(([id, name]) => database(id, name))
        .join("\n")}
      ${Object.entries(tags)
        .map(
          ([id, value]) =>
            `new d1.D1DatabaseTags("tags:${id}", { config: { DatabaseId: ${id}.outputRef("DatabaseId"), Tags: ${JSON.stringify(value)} } });`,
        )
        .join("\n")}
      `,
    );
  }

  async function databaseId(id: Id): Promise<string> {
    const database = (await databasesWithPrefix(project.scope)).find(
      ({ name }) => name === names[id],
    );
    expect(database).toBeDefined();
    return database!.uuid;
  }

  async function getTags(id: Id) {
    const { errors, result } = await api<{ tags: Record<string, string> }>(
      "GET",
      `/tags?resource_type=d1_database&resource_id=${await databaseId(id)}`,
    );
    expect(errors).toEqual([]);
    return result.tags;
  }

  async function setTags(id: Id, tags: Record<string, string>) {
    const { errors } = await api("PUT", "/tags", {
      resource_type: "d1_database",
      resource_id: await databaseId(id),
      tags,
    });
    expect(errors).toEqual([]);
  }

  async function deleteTags(id: Id) {
    const { status } = await api(
      "DELETE",
      `/tags?resource_type=d1_database&resource_id=${await databaseId(id)}`,
    );
    expect(status).toBe(204);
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

  const platform = { team: "platform" };
  const production = { team: "platform", env: "prod" };

  it("tags new databases, and then plans no change", async () => {
    writeProject({ orders: unusual, european: platform });
    await project.notation("deploy");

    expect(await getTags("orders")).toEqual(unusual);
    expect(await getTags("european")).toEqual(platform);
    expect(await getTags("theirs")).toEqual({});
    expect(await decisions()).toEqual({
      "cloudflare:d1-database:database:orders": "noop",
      "cloudflare:d1-database:database:theirs": "noop",
      "cloudflare:d1-database:database:european": "noop",
      "cloudflare:d1-database-tags:tags:orders": "noop",
      "cloudflare:d1-database-tags:tags:european": "noop",
    });
  });

  it("replaces the tags in place", async () => {
    writeProject({ orders: production, european: platform });
    expect(await decisions()).toMatchObject({
      "cloudflare:d1-database-tags:tags:orders": "update",
    });
    await project.notation("deploy");

    expect(await getTags("orders")).toEqual(production);
  });

  it("tags the database again after the tags were deleted outside notation", async () => {
    await deleteTags("orders");
    expect(await getTags("orders")).toEqual({});

    await project.notation("deploy");

    expect(await getTags("orders")).toEqual(production);
  });

  it("deletes the tags when the resource is removed, and sets them when it is added back", async () => {
    writeProject({ european: platform });
    await project.notation("deploy");
    expect(await getTags("orders")).toEqual({});

    writeProject({ orders: platform, european: platform });
    await project.notation("deploy");
    expect(await getTags("orders")).toEqual(platform);
  });

  it("doesn't take over tags that were set outside notation", async () => {
    await setTags("theirs", { theirs: "1" });
    try {
      writeProject({ orders: platform, theirs: platform, european: platform });

      await expect(project.notation("deploy")).rejects.toThrow(
        /already has tags/,
      );

      expect(await getTags("theirs")).toEqual({ theirs: "1" });
    } finally {
      // Before the database is deleted, as Cloudflare keeps the tags of a
      // deleted database.
      await deleteTags("theirs");
    }
  });

  it("deletes the tags and the databases on destroy", async () => {
    await project.notation("destroy");

    expect(await databasesWithPrefix(project.scope)).toEqual([]);
  });
});
