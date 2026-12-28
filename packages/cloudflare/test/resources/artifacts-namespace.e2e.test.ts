import { beforeAll, expect, it } from "vitest";
import { api, describeE2e, runPrefix, useProject } from "../e2e";

type NamespaceConfig = { Namespace: string; Jurisdiction?: string };

type CloudflareNamespace = {
  namespace: string;
  jurisdiction: string;
  created_at: string;
};

const NAMESPACES = "/artifacts/namespaces";

describeE2e("ArtifactsNamespace", () => {
  const project = useProject();
  // The upper case, the dot and the trailing underscore show that Cloudflare
  // stores a name as it is sent.
  const agents = `${project.scope}Agents.v1_`;
  const drafts = `${project.scope}drafts`;
  const taken = `${project.scope}Taken`;

  const agentsConfig: NamespaceConfig = {
    Namespace: agents,
    Jurisdiction: "eu",
  };
  const draftsConfig: NamespaceConfig = { Namespace: drafts };

  function writeProject(namespaces: Record<string, NamespaceConfig>) {
    const declarations = Object.entries(namespaces).map(
      ([id, config]) =>
        `new artifacts.ArtifactsNamespace(${JSON.stringify(id)}, { config: ${JSON.stringify(config)} });`,
    );
    project.write(
      "infra/main.ts",
      `
      import { artifacts } from "@notation/cloudflare/resources";

      ${declarations.join("\n      ")}
      `,
    );
  }

  async function getNamespace(
    name: string,
  ): Promise<CloudflareNamespace | undefined> {
    const response = await api<CloudflareNamespace>(
      "GET",
      `${NAMESPACES}/${name}`,
    );
    if (response.status === 404) return undefined;
    if (!response.success) {
      throw new Error(
        `Reading the namespace ${name} failed: ${JSON.stringify(response.errors)}`,
      );
    }
    return response.result;
  }

  async function remove(path: string) {
    const response = await api("DELETE", `${NAMESPACES}/${path}`);
    if (![202, 204, 404].includes(response.status)) {
      throw new Error(
        `Deleting ${path} failed: ${JSON.stringify(response.errors)}`,
      );
    }
  }

  // Cleanups run in reverse order, so this check is registered first to run
  // last. It isn't part of the check for leftovers in `useProject`, because
  // the other e2e tests would then need a token with the Artifacts permission.
  beforeAll(() => {
    project.onCleanup(async () => {
      const left: string[] = [];
      for (const name of [agents, drafts, taken]) {
        if (await getNamespace(name)) left.push(name);
      }
      if (left.length > 0) {
        throw new Error(
          `The run ${runPrefix} left these Artifacts namespaces: ${left.join(", ")}`,
        );
      }
    });
  });

  it("creates a namespace in a jurisdiction, and an unrestricted one", async () => {
    writeProject({
      "namespace:agents": agentsConfig,
      "namespace:drafts": draftsConfig,
    });
    await project.notation("deploy");

    expect(await getNamespace(agents)).toMatchObject({
      namespace: agents,
      jurisdiction: "eu",
    });
    expect(await getNamespace(drafts)).toMatchObject({
      namespace: drafts,
      jurisdiction: "unrestricted",
    });
  });

  it("plans and changes nothing on the next deploy", async () => {
    const before = [await getNamespace(agents), await getNamespace(drafts)];

    const plan = await project.plan();
    expect(
      plan.nodes.map((node: { decision: string }) => node.decision),
    ).toEqual(["noop", "noop"]);
    await project.notation("deploy");

    expect([await getNamespace(agents), await getNamespace(drafts)]).toEqual(
      before,
    );
  });

  it("refuses a change that would replace the namespace, and keeps it", async () => {
    const before = await getNamespace(agents);
    writeProject({
      "namespace:agents": { ...agentsConfig, Jurisdiction: "us" },
      "namespace:drafts": draftsConfig,
    });

    await expect(project.notation("deploy")).rejects.toThrow(
      "Cloudflare can't change an Artifacts namespace",
    );
    expect(await getNamespace(agents)).toEqual(before);
  });

  it("replaces only an empty namespace with --replace and --override-loss-protection", async () => {
    const replace = async () => {
      const override = [
        "--override-loss-protection",
        "cloudflare:artifacts-namespace:namespace:agents",
      ];
      const { nodes } = await project.plan([
        "--replace",
        "cloudflare:artifacts-namespace:namespace:agents",
        ...override,
      ]);
      const { instanceHash } = nodes.find(
        (node) => node.id === "cloudflare:artifacts-namespace:namespace:agents",
      )!;
      await project.notation([
        "deploy",
        "--replace",
        `cloudflare:artifacts-namespace:namespace:agents@${instanceHash}`,
        ...override,
      ]);
    };
    const before = await getNamespace(agents);
    const repository = await api("POST", `${NAMESPACES}/${agents}/repos`, {
      name: `${runPrefix}-repo`,
    });
    expect(repository.errors).toEqual([]);

    await expect(replace()).rejects.toThrow("still has repositories");
    expect(await getNamespace(agents)).toMatchObject({
      jurisdiction: "eu",
      created_at: before!.created_at,
    });

    await remove(`${agents}/repos/${runPrefix}-repo`);
    await replace();
    expect(await getNamespace(agents)).toMatchObject({ jurisdiction: "us" });
  });

  it("creates a namespace again that was deleted outside notation", async () => {
    await remove(drafts);
    expect(await getNamespace(drafts)).toBeUndefined();

    await project.notation("deploy");

    expect(await getNamespace(drafts)).toMatchObject({
      jurisdiction: "unrestricted",
    });
  });

  it("fails to deploy a namespace whose name is taken in any case, and leaves the existing one", async () => {
    const existing = await api("POST", NAMESPACES, { namespace: taken });
    if (existing.success) project.onCleanup(() => remove(taken));
    expect(existing.errors).toEqual([]);
    const before = await getNamespace(taken);

    for (const Namespace of [taken, taken.toLowerCase()]) {
      writeProject({
        "namespace:agents": { ...agentsConfig, Jurisdiction: "us" },
        "namespace:drafts": draftsConfig,
        "namespace:taken": { Namespace },
      });
      await expect(project.notation("deploy")).rejects.toThrow(
        `An Artifacts namespace named ${Namespace} already exists`,
      );
    }
    expect(await getNamespace(taken)).toEqual(before);
  });

  it("deletes its own namespaces on destroy, and no other namespace", async () => {
    await project.notation("destroy");

    expect(await getNamespace(agents)).toBeUndefined();
    expect(await getNamespace(drafts)).toBeUndefined();
    expect(await getNamespace(taken)).toBeDefined();
  });
});
