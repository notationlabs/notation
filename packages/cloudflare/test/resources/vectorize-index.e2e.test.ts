import { beforeAll, expect, it } from "vitest";
import type { VectorizeIndexConfig } from "src/resources/vectorize";
import { api, describeE2e, runPrefix, useProject } from "../e2e";

type IndexConfig = {
  IndexName: string;
  Description?: string;
  Config: VectorizeIndexConfig;
};

type CloudflareIndex = {
  name: string;
  description: string;
  config: { dimensions: number; metric: string; preset?: string };
  created_on: string;
};

describeE2e("VectorizeIndex", () => {
  const project = useProject();
  const products = `${project.scope}products`;
  const articles = `${project.scope}articles`;
  const taken = `${project.scope}taken`;

  const productsConfig: IndexConfig = {
    IndexName: products,
    Description: "Product embeddings",
    Config: { dimensions: 32, metric: "euclidean" },
  };
  const articlesConfig: IndexConfig = {
    IndexName: articles,
    Config: { preset: "@cf/baai/bge-small-en-v1.5" },
  };

  function writeProject(indexes: Record<string, IndexConfig>) {
    const declarations = Object.entries(indexes).map(
      ([id, config]) =>
        `new vectorize.VectorizeIndex(${JSON.stringify(id)}, { config: ${JSON.stringify(config)} });`,
    );
    project.write(
      "infra/main.ts",
      `
      import { vectorize } from "@notation/cloudflare/resources";

      ${declarations.join("\n      ")}
      `,
    );
  }

  async function getIndex(name: string): Promise<CloudflareIndex | undefined> {
    const response = await api<CloudflareIndex>(
      "GET",
      `/vectorize/v2/indexes/${name}`,
    );
    // Cloudflare returns 410 for the name of a deleted index, and 404 for a
    // name that it doesn't know.
    if (response.status === 404 || response.status === 410) return undefined;
    if (!response.success) {
      throw new Error(
        `Reading the index ${name} failed: ${JSON.stringify(response.errors)}`,
      );
    }
    return response.result;
  }

  async function deleteIndex(name: string) {
    const response = await api("DELETE", `/vectorize/v2/indexes/${name}`);
    if (!response.success && ![404, 410].includes(response.status)) {
      throw new Error(
        `Deleting the index ${name} failed: ${JSON.stringify(response.errors)}`,
      );
    }
  }

  async function indexesOfRun(): Promise<string[]> {
    const response = await api<CloudflareIndex[]>(
      "GET",
      "/vectorize/v2/indexes",
    );
    if (!response.success) {
      throw new Error(
        `Listing the indexes failed: ${JSON.stringify(response.errors)}`,
      );
    }
    return response.result
      .map((index) => index.name)
      .filter((name) => name.startsWith(runPrefix))
      .sort();
  }

  // Cleanups run in reverse order, so this check is registered first to run
  // last. It isn't part of the check for leftovers in `useProject`, because
  // the other e2e tests would then need a token with the Vectorize permission.
  beforeAll(() => {
    project.onCleanup(async () => {
      const left = await indexesOfRun();
      if (left.length > 0) {
        throw new Error(`The run left these indexes: ${left.join(", ")}`);
      }
    });
  });

  it("creates an index from dimensions and a metric, and one from a preset", async () => {
    writeProject({
      "index:products": productsConfig,
      "index:articles": articlesConfig,
    });
    await project.notation("deploy");

    expect(await getIndex(products)).toMatchObject({
      name: products,
      description: "Product embeddings",
      config: { dimensions: 32, metric: "euclidean" },
    });
    expect(await getIndex(articles)).toMatchObject({
      name: articles,
      description: "",
      config: {
        preset: "@cf/baai/bge-small-en-v1.5",
        dimensions: 384,
        metric: "cosine",
      },
    });
  });

  it("changes nothing on the next deploy", async () => {
    const before = [await getIndex(products), await getIndex(articles)];

    await project.notation("deploy");

    expect([await getIndex(products), await getIndex(articles)]).toEqual(
      before,
    );
  });

  it("refuses a change that would replace the index, and keeps the index", async () => {
    const before = await getIndex(products);
    writeProject({
      "index:products": {
        ...productsConfig,
        Config: { dimensions: 64, metric: "euclidean" },
      },
      "index:articles": articlesConfig,
    });

    await expect(project.notation("deploy")).rejects.toThrow(
      "a replace deletes it with its vectors",
    );
    expect(await getIndex(products)).toEqual(before);
  });

  it("replaces the index with --replace and --override-loss-protection", async () => {
    const { nodes } = await project.plan([
      "--replace",
      "cloudflare:vectorize-index:index:products",
      "--override-loss-protection",
      "cloudflare:vectorize-index:index:products",
    ]);
    const { instanceHash } = nodes.find(
      (node) => node.id === "cloudflare:vectorize-index:index:products",
    )!;
    await project.notation([
      "deploy",
      "--replace",
      `cloudflare:vectorize-index:index:products@${instanceHash}`,
      "--override-loss-protection",
      "cloudflare:vectorize-index:index:products",
    ]);

    expect(await getIndex(products)).toMatchObject({
      config: { dimensions: 64, metric: "euclidean" },
    });
  });

  it("creates an index again that was deleted outside notation", async () => {
    await deleteIndex(articles);
    expect(await getIndex(articles)).toBeUndefined();

    await project.notation("deploy");

    expect(await getIndex(articles)).toMatchObject({
      config: { preset: "@cf/baai/bge-small-en-v1.5" },
    });
  });

  it("fails to deploy an index whose name another index has, and leaves that index", async () => {
    const existing = await api("POST", "/vectorize/v2/indexes", {
      name: taken,
      config: { dimensions: 32, metric: "cosine" },
    });
    if (existing.success) project.onCleanup(() => deleteIndex(taken));
    expect(existing.errors).toEqual([]);
    const before = await getIndex(taken);

    writeProject({
      "index:products": {
        ...productsConfig,
        Config: { dimensions: 64, metric: "euclidean" },
      },
      "index:articles": articlesConfig,
      "index:taken": { ...productsConfig, IndexName: taken },
    });
    await expect(project.notation("deploy")).rejects.toThrow(
      `A Vectorize index named ${taken} already exists`,
    );
    expect(await getIndex(taken)).toEqual(before);
  });

  it("deletes its own indexes on destroy, and no other index", async () => {
    await project.notation("destroy");

    expect(await getIndex(products)).toBeUndefined();
    expect(await getIndex(articles)).toBeUndefined();
    expect(await getIndex(taken)).toBeDefined();
  });
});
