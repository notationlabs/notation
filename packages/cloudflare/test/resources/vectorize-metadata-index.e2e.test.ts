/** @module-tag slow */
import { beforeAll, expect, it } from "vitest";
import { api, describeE2e, runPrefix, useProject } from "../e2e";

type MetadataIndex = { propertyName: string; indexType: string };

type Declared = { PropertyName: string; IndexType: string };

// Cloudflare takes one to three minutes to process a create or a delete, and
// a replace waits for both.
const PROCESSED_WITHIN_MS = 8 * 60_000;
const DEPLOY_TIMEOUT_MS = 16 * 60_000;

describeE2e("VectorizeMetadataIndex", () => {
  const project = useProject();
  const products = `${project.scope}products`;
  const articles = `${project.scope}articles`;

  const category = { PropertyName: "category", IndexType: "string" };
  const price = { PropertyName: "offer.price", IndexType: "number" };
  const inStock = { PropertyName: "inStock", IndexType: "boolean" };

  function writeProject({
    ofProducts = { category, price, inStock },
    articlesDimensions = 32,
  }: {
    ofProducts?: Record<string, Declared>;
    articlesDimensions?: number;
  } = {}) {
    const declarations = Object.entries(ofProducts).map(
      ([id, config]) =>
        `new vectorize.VectorizeMetadataIndex("metadata:${id}", { config: ${JSON.stringify(config)}, dependencies: { index: products } });`,
    );
    project.write(
      "infra/main.ts",
      `
      import { vectorize } from "@notation/cloudflare/resources";

      const products = new vectorize.VectorizeIndex("index:products", {
        config: { IndexName: ${JSON.stringify(products)}, Config: { dimensions: 32, metric: "cosine" } },
      });
      ${declarations.join("\n      ")}

      const articles = new vectorize.VectorizeIndex("index:articles", {
        config: { IndexName: ${JSON.stringify(articles)}, Config: { dimensions: ${articlesDimensions}, metric: "cosine" } },
      });
      new vectorize.VectorizeMetadataIndex("metadata:topic", {
        config: { PropertyName: "topic", IndexType: "string" },
        dependencies: { index: articles },
      });
      `,
    );
  }

  /** The metadata indexes of an index, or `undefined` if it doesn't exist. */
  async function metadataIndexes(
    index: string,
  ): Promise<MetadataIndex[] | undefined> {
    const response = await api<{ metadataIndexes: MetadataIndex[] }>(
      "GET",
      `/vectorize/v2/indexes/${index}/metadata_index/list`,
    );
    if (response.status === 404 || response.status === 410) return undefined;
    if (!response.success) {
      throw new Error(
        `Listing the metadata indexes of ${index} failed: ${JSON.stringify(response.errors)}`,
      );
    }
    return response.result.metadataIndexes.sort((a, b) =>
      a.propertyName.localeCompare(b.propertyName),
    );
  }

  async function change(action: "create" | "delete", body: object) {
    const response = await api(
      "POST",
      `/vectorize/v2/indexes/${products}/metadata_index/${action}`,
      body,
    );
    expect(response.errors).toEqual([]);
  }

  // This cleanup runs after the deployment is destroyed. See the same check in
  // `vectorize-index.e2e.test.ts`.
  beforeAll(() => {
    project.onCleanup(async () => {
      const response = await api<{ name: string }[]>(
        "GET",
        "/vectorize/v2/indexes",
      );
      expect(response.errors).toEqual([]);
      const left = response.result
        .map((index) => index.name)
        .filter((name) => name.startsWith(runPrefix));
      if (left.length > 0) {
        throw new Error(`The run left these indexes: ${left.join(", ")}`);
      }
    });
  });

  it(
    "creates metadata indexes, and waits until Cloudflare lists them",
    { timeout: DEPLOY_TIMEOUT_MS },
    async () => {
      writeProject();
      await project.notation("deploy");

      expect(await metadataIndexes(products)).toEqual([
        { propertyName: "category", indexType: "String" },
        { propertyName: "inStock", indexType: "Bool" },
        { propertyName: "offer.price", indexType: "Number" },
      ]);
      expect(await metadataIndexes(articles)).toEqual([
        { propertyName: "topic", indexType: "String" },
      ]);
    },
  );

  it("changes nothing on the next deploy", async () => {
    const plan = JSON.parse(await project.notation(["plan", "--json"]));
    expect(
      plan.nodes.map((node: { decision: string }) => node.decision),
    ).toEqual(plan.nodes.map(() => "noop"));

    const events = (await project.notation("deploy"))
      .split("\n")
      .filter((line) => line.includes('"reconciler.deploy.decision"'))
      .map((line) => JSON.parse(line) as { decision: string });
    expect(events.map((event) => event.decision)).toEqual(
      plan.nodes.map(() => "noop"),
    );
  });

  it("refuses a change of the type, and keeps the metadata index", async () => {
    writeProject({
      ofProducts: {
        category: { ...category, IndexType: "number" },
        price,
        inStock,
      },
    });

    await expect(project.notation("deploy")).rejects.toThrow(
      "a replace deletes it and creates one that doesn't cover the vectors",
    );
    expect(await metadataIndexes(products)).toContainEqual({
      propertyName: "category",
      indexType: "String",
    });
  });

  it(
    "leaves a metadata index that it didn't create",
    { timeout: DEPLOY_TIMEOUT_MS },
    async () => {
      // The next test needs the delete, which Cloudflare processes at the same
      // time.
      await change("delete", { propertyName: "inStock" });
      await change("create", { propertyName: "brand", indexType: "string" });
      // For some seconds after a change, the list call can return the old list
      // again, so the change has to show in several calls in a row.
      let inARow = 0;
      await expect
        .poll(
          async () => {
            const listed = await metadataIndexes(products);
            const names = listed?.map((index) => index.propertyName).join();
            inARow = names === "brand,category,offer.price" ? inARow + 1 : 0;
            return inARow;
          },
          { timeout: PROCESSED_WITHIN_MS, interval: 5_000 },
        )
        .toBeGreaterThanOrEqual(5);

      writeProject({
        ofProducts: {
          category,
          price,
          brand: { PropertyName: "brand", IndexType: "string" },
        },
      });
      await expect(project.notation("deploy")).rejects.toThrow(
        `of the Vectorize index ${products} already exists`,
      );
      expect(await metadataIndexes(products)).toContainEqual({
        propertyName: "brand",
        indexType: "String",
      });
    },
  );

  it(
    "replaces a metadata index, creates one that was deleted outside notation, and creates one again with its replaced index",
    { timeout: DEPLOY_TIMEOUT_MS },
    async () => {
      writeProject({
        ofProducts: {
          category: { ...category, IndexType: "number" },
          price,
          inStock,
        },
        articlesDimensions: 64,
      });
      const replaced = ["metadata:category", "index:articles"];
      const allowed = replaced.flatMap((id) => [
        "--override-loss-protection",
        id,
      ]);
      const { nodes } = JSON.parse(
        await project.notation([
          "plan",
          "--json",
          ...replaced.flatMap((id) => ["--replace", id]),
          ...allowed,
        ]),
      ) as { nodes: { id: string; instanceHash: string }[] };
      await project.notation([
        "deploy",
        ...replaced.flatMap((id) => [
          "--replace",
          `${id}@${nodes.find((node) => node.id === id)!.instanceHash}`,
        ]),
        ...allowed,
      ]);

      expect(await metadataIndexes(products)).toEqual([
        { propertyName: "brand", indexType: "String" },
        { propertyName: "category", indexType: "Number" },
        { propertyName: "inStock", indexType: "Bool" },
        { propertyName: "offer.price", indexType: "Number" },
      ]);
      expect(await metadataIndexes(articles)).toEqual([
        { propertyName: "topic", indexType: "String" },
      ]);
    },
  );

  it(
    "deletes the metadata indexes and their indexes on destroy",
    { timeout: DEPLOY_TIMEOUT_MS },
    async () => {
      await project.notation("destroy");

      expect(await metadataIndexes(products)).toBeUndefined();
      expect(await metadataIndexes(articles)).toBeUndefined();
    },
  );
});
