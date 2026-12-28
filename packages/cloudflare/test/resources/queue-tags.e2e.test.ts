import { expect, it } from "vitest";
import { api, describeE2e, queuesWithPrefix, useProject } from "../e2e";

describeE2e("QueueTags", () => {
  const project = useProject();
  const names = {
    jobs: `${project.scope}jobs`,
    theirs: `${project.scope}theirs`,
    // Cloudflare tags a queue in a jurisdiction like any other.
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

  /** Declares the three queues, and tags each one that has tags in `tags`. */
  function writeProject(tags: Partial<Record<Id, object>>) {
    const queue = (id: string, name: string) => {
      const config = {
        QueueName: name,
        ...(id === "european" && { Jurisdiction: "eu" }),
      };
      return `const ${id} = new queues.Queue("queue:${id}", { config: ${JSON.stringify(config)} });`;
    };
    project.write(
      "infra/main.ts",
      `
      import { queues } from "@notation/cloudflare/resources";

      ${Object.entries(names)
        .map(([id, name]) => queue(id, name))
        .join("\n")}
      ${Object.entries(tags)
        .map(
          ([id, value]) =>
            `new queues.QueueTags("tags:${id}", { config: { QueueId: ${id}.outputRef("QueueId"), Tags: ${JSON.stringify(value)} } });`,
        )
        .join("\n")}
      `,
    );
  }

  async function queueId(id: Id): Promise<string> {
    const queue = (await queuesWithPrefix(project.scope)).find(
      ({ queue_name }) => queue_name === names[id],
    );
    expect(queue).toBeDefined();
    return queue!.queue_id;
  }

  async function getTags(id: Id) {
    const { errors, result } = await api<{ tags: Record<string, string> }>(
      "GET",
      `/tags?resource_type=queue&resource_id=${await queueId(id)}`,
    );
    expect(errors).toEqual([]);
    return result.tags;
  }

  async function setTags(id: Id, tags: Record<string, string>) {
    const { errors } = await api("PUT", "/tags", {
      resource_type: "queue",
      resource_id: await queueId(id),
      tags,
    });
    expect(errors).toEqual([]);
  }

  async function deleteTags(id: Id) {
    const { status } = await api(
      "DELETE",
      `/tags?resource_type=queue&resource_id=${await queueId(id)}`,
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

  it("tags new queues, and then plans no change", async () => {
    writeProject({ jobs: unusual, european: platform });
    await project.notation("deploy");

    expect(await getTags("jobs")).toEqual(unusual);
    expect(await getTags("european")).toEqual(platform);
    expect(await getTags("theirs")).toEqual({});
    expect(await decisions()).toEqual({
      "cloudflare:queue:queue:jobs": "noop",
      "cloudflare:queue:queue:theirs": "noop",
      "cloudflare:queue:queue:european": "noop",
      "cloudflare:queue-tags:tags:jobs": "noop",
      "cloudflare:queue-tags:tags:european": "noop",
    });
  });

  it("replaces the tags in place", async () => {
    writeProject({ jobs: production, european: platform });
    expect(await decisions()).toMatchObject({
      "cloudflare:queue-tags:tags:jobs": "update",
    });
    await project.notation("deploy");

    expect(await getTags("jobs")).toEqual(production);
  });

  it("tags the queue again after the tags were deleted outside notation", async () => {
    await deleteTags("jobs");
    expect(await getTags("jobs")).toEqual({});

    await project.notation("deploy");

    expect(await getTags("jobs")).toEqual(production);
  });

  it("deletes the tags when the resource is removed, and sets them when it is added back", async () => {
    writeProject({ european: platform });
    await project.notation("deploy");
    expect(await getTags("jobs")).toEqual({});

    writeProject({ jobs: platform, european: platform });
    await project.notation("deploy");
    expect(await getTags("jobs")).toEqual(platform);
  });

  it("doesn't take over tags that were set outside notation", async () => {
    await setTags("theirs", { theirs: "1" });
    try {
      writeProject({ jobs: platform, theirs: platform, european: platform });

      await expect(project.notation("deploy")).rejects.toThrow(
        /already has tags/,
      );

      expect(await getTags("theirs")).toEqual({ theirs: "1" });
    } finally {
      // Before the queue is deleted, as Cloudflare keeps the tags of a
      // deleted queue.
      await deleteTags("theirs");
    }
  });

  it("deletes the tags and the queues on destroy", async () => {
    await project.notation("destroy");

    expect(await queuesWithPrefix(project.scope)).toEqual([]);
  });
});
