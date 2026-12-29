import { beforeAll, expect, it } from "vitest";
import { api, describeE2e, runPrefix, useProject } from "../e2e";

type RepositoryConfig = {
  RepositoryName: string;
  Description?: string;
  DefaultBranch?: string;
  ReadOnly?: boolean;
};

type CloudflareRepository = {
  id: string;
  name: string;
  description: string | null;
  default_branch: string;
  read_only: boolean;
  remote: string;
};

describeE2e("ArtifactsRepository", () => {
  const project = useProject();
  const namespace = `${project.scope}agents`;
  const namespacePath = `/artifacts/namespaces/${namespace}`;

  const memoryId = "repository:memory";
  const memoryResourceId = "cloudflare:artifacts-repository:repository:memory";
  // The upper case and the dot at the end show that Cloudflare stores a name
  // as it is sent.
  const memory = `${runPrefix}-Memory.v1.`;
  const drafts = `${runPrefix}-drafts`;
  const taken = `${runPrefix}-Taken`;

  const memoryConfig: RepositoryConfig = {
    RepositoryName: memory,
    // 1,024 characters for Cloudflare, and a longer `length` in JavaScript.
    Description: `  two\nlines ${"😀".repeat(1012)}`,
    DefaultBranch: "release/1.x",
    ReadOnly: true,
  };
  const draftsConfig: RepositoryConfig = { RepositoryName: drafts };
  const both = { [memoryId]: memoryConfig, "repository:drafts": draftsConfig };

  function writeProject(
    repositories: Record<string, RepositoryConfig>,
    jurisdiction = "unrestricted",
  ) {
    const declarations = Object.entries(repositories).map(
      ([id, config]) =>
        `new artifacts.ArtifactsRepository(${JSON.stringify(id)}, { config: ${JSON.stringify(config)}, dependencies: { namespace } });`,
    );
    project.write(
      "infra/main.ts",
      `
      import { artifacts } from "@notation/cloudflare/resources";

      const namespace = new artifacts.ArtifactsNamespace("namespace:agents", {
        config: { Namespace: "${namespace}", Jurisdiction: "${jurisdiction}" },
      });
      ${declarations.join("\n      ")}
      `,
    );
  }

  async function get<T>(path: string): Promise<T | undefined> {
    const response = await api<T>("GET", path);
    if (response.status === 404) return undefined;
    if (!response.success) {
      throw new Error(
        `Reading ${path} failed: ${JSON.stringify(response.errors)}`,
      );
    }
    return response.result;
  }

  const getNamespace = () => get<{ jurisdiction: string }>(namespacePath);
  const getRepository = (name: string) =>
    get<CloudflareRepository>(`${namespacePath}/repos/${name}`);

  async function removeRepository(name: string) {
    const response = await api("DELETE", `${namespacePath}/repos/${name}`);
    if (![202, 404].includes(response.status)) {
      throw new Error(
        `Deleting ${name} failed: ${JSON.stringify(response.errors)}`,
      );
    }
  }

  /** Replaces the resources `ids`, as a user would: with a plan, then a deploy. */
  async function replace(ids: string[]) {
    const override = ids.flatMap((id) => ["--override-loss-protection", id]);
    const { nodes } = await project.plan([
      ...ids.flatMap((id) => ["--replace", id]),
      ...override,
    ]);
    await project.notation([
      "deploy",
      ...ids.flatMap((id) => {
        const node = nodes.find((node) => node.id === id);
        return ["--replace", `${id}@${node!.instanceHash}`];
      }),
      ...override,
    ]);
  }

  // Cleanups run in reverse order, so this check is registered first to run
  // last. Cloudflare deletes only an empty namespace, so without the namespace
  // there are no repositories either. A test that creates a repository outside
  // the deployment keeps the namespace from being destroyed until its cleanup
  // has run, so this deletes a namespace that is still there.
  beforeAll(() => {
    project.onCleanup(async () => {
      const left = await getNamespace();
      if (!left) return;
      const deleted = await api("DELETE", namespacePath);
      throw new Error(
        `The run left the Artifacts namespace ${namespace}. Deleting it answered ${deleted.status} ${JSON.stringify(deleted.errors)}`,
      );
    });
  });

  it("creates a repository with each setting, and one with only a name", async () => {
    writeProject(both);
    await project.notation("deploy");

    expect(await getRepository(memory)).toMatchObject({
      name: memory,
      description: memoryConfig.Description,
      default_branch: "release/1.x",
      read_only: true,
    });
    expect(await getRepository(drafts)).toMatchObject({
      name: drafts,
      description: null,
      default_branch: "main",
      read_only: false,
    });
  });

  it("plans and changes nothing on the next deploy", async () => {
    const before = [await getRepository(memory), await getRepository(drafts)];

    const plan = await project.plan();
    expect(
      plan.nodes.map((node: { decision: string }) => node.decision),
    ).toEqual(["noop", "noop", "noop"]);
    await project.notation("deploy");

    expect([await getRepository(memory), await getRepository(drafts)]).toEqual(
      before,
    );
  });

  it("refuses a change that would replace the repository, and keeps it", async () => {
    const before = await getRepository(memory);
    writeProject({ ...both, [memoryId]: { ...memoryConfig, ReadOnly: false } });

    await expect(project.notation("deploy")).rejects.toThrow(
      "Cloudflare can't change an Artifacts repository",
    );
    expect(await getRepository(memory)).toEqual(before);
  });

  it("replaces the repository under the same name with --replace and --override-loss-protection", async () => {
    const before = await getRepository(memory);

    await replace([memoryResourceId]);

    const after = await getRepository(memory);
    expect(after).toMatchObject({ name: memory, read_only: false });
    expect(after!.id).not.toBe(before!.id);
  });

  it("replaces the namespace only when its repositories may be replaced too", async () => {
    const before = await getRepository(memory);
    const repositories = {
      [memoryId]: { ...memoryConfig, ReadOnly: false },
    };
    // Remove the other repository from code, which deletes it.
    writeProject(repositories);
    await project.notation("deploy");
    expect(await getRepository(drafts)).toBeUndefined();

    writeProject(repositories, "eu");
    await expect(
      replace(["cloudflare:artifacts-namespace:namespace:agents"]),
    ).rejects.toThrow(
      `${memoryResourceId}: Cloudflare can't change an Artifacts repository`,
    );
    expect(await getRepository(memory)).toEqual(before);

    await replace([
      "cloudflare:artifacts-namespace:namespace:agents",
      memoryResourceId,
    ]);
    expect(await getNamespace()).toMatchObject({ jurisdiction: "eu" });
    const after = await getRepository(memory);
    expect(after!.id).not.toBe(before!.id);
  });

  it("creates a repository again that was deleted outside notation", async () => {
    await removeRepository(memory);
    expect(await getRepository(memory)).toBeUndefined();

    await project.notation("deploy");

    expect(await getRepository(memory)).toMatchObject({ name: memory });
  });

  it("fails to deploy a repository whose name is taken in any case, and leaves the existing one", async () => {
    const existing = await api("POST", `${namespacePath}/repos`, {
      name: taken,
    });
    if (existing.success) project.onCleanup(() => removeRepository(taken));
    expect(existing.errors).toEqual([]);
    const before = await getRepository(taken);

    for (const RepositoryName of [taken, taken.toLowerCase()]) {
      writeProject(
        {
          [memoryId]: { ...memoryConfig, ReadOnly: false },
          "repository:taken": { RepositoryName },
        },
        "eu",
      );
      await expect(project.notation("deploy")).rejects.toThrow(
        `already has a repository named ${taken}`,
      );
    }
    expect(await getRepository(taken)).toEqual(before);
  });

  it("deletes its own repositories on destroy, and no other repository", async () => {
    await expect(project.notation("destroy")).rejects.toThrow(
      "still has repositories",
    );
    expect(await getRepository(memory)).toBeUndefined();
    expect(await getRepository(taken)).toBeDefined();

    await removeRepository(taken);
    await project.notation("destroy");
    expect(await getNamespace()).toBeUndefined();
  });
});
