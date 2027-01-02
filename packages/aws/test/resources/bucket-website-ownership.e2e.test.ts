import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { collectResourceGraph } from "@notation/resource";
import { Bucket, BucketWebsite } from "src/resources/s3";
import { s3Client } from "src/resources/utils/aws-clients";
import { describeE2e, runPrefix } from "../e2e";

// PutBucketWebsite overwrites, so only the read before the create protects a
// website that exists. The blueprint saw no stale reads of a website, unlike
// those of CORS and lifecycle rules, so the refusal doesn't depend on timing.
describeE2e("BucketWebsite ownership", () => {
  const name = `${runPrefix}-owner`;

  /** An app with its own state. */
  function app(stage: string, declare: () => void) {
    const scope = { app: runPrefix, stage };
    const dir = mkdtempSync(join(tmpdir(), `${runPrefix}-`));
    const runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(dir, "state.db"),
    });
    const graph = async () => ({
      resources: (await collectResourceGraph(declare, { scope })).resources,
      runtime,
    });
    return {
      deploy: async () =>
        runHoldingDeployment({
          ...(await graph()),
          workflowId: "deploy",
          executionId: "deploy",
        }),
      destroy: async () =>
        runHoldingDeployment({
          ...(await graph()),
          workflowId: "destroy",
          executionId: "destroy",
          params: { approval: "all" },
        }),
      state: runtime.state,
      close: () => {
        runtime.close();
        rmSync(dir, { recursive: true });
      },
    };
  }

  const website = async () => {
    const { $metadata: _, ...live } = (await s3Client().getBucketWebsite({
      Bucket: name,
    })) as Record<string, unknown>;
    return live;
  };

  it("refuses a second create with the same key", async () => {
    const first = app("first", () => {
      const bucket = new Bucket("bucket", { config: { Bucket: name } });
      new BucketWebsite("website", {
        config: {
          Bucket: bucket.outputRef("Bucket"),
          IndexDocument: { Suffix: "first.html" },
        },
      });
    });
    const second = app("second", () => {
      new BucketWebsite("other-website", {
        config: { Bucket: name, IndexDocument: { Suffix: "second.html" } },
      });
    });

    try {
      await first.deploy();
      const before = await website();
      expect(before).toMatchObject({ IndexDocument: { Suffix: "first.html" } });

      await expect(second.deploy()).rejects.toThrow(
        "Refusing to take over an existing BucketWebsite",
      );
      expect(await website()).toEqual(before);

      // The refused create leaves nothing that a destroy could delete.
      await second.destroy();
      expect(await second.state.values()).toHaveLength(0);
      expect(await website()).toEqual(before);
    } finally {
      // Deletes the website and the bucket by the keys that deploy recorded.
      await first.destroy();
      expect(await first.state.values()).toHaveLength(0);
    }
    await expect(s3Client().headBucket({ Bucket: name })).rejects.toThrow();
    first.close();
    second.close();
  });
});
