import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import type { ReconcilerEvent } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { Bucket, BucketObjectLockConfiguration } from "src/resources/s3";
import { s3Client } from "src/resources/utils/aws-clients";
import { describeE2e, runPrefix } from "../e2e";

// Without a default retention and without objects, nothing is ever locked. The
// shared test needs a change that deploy can update, and a default retention is
// the only one. So no test sets one in S3, and the resource stays Untested.
describeE2e("BucketObjectLockConfiguration without a Rule", () => {
  it("turns Object Lock on, and leaves it on without the resource", async () => {
    const scope = { app: runPrefix, stage: "e2e" };
    const dir = mkdtempSync(join(tmpdir(), `${runPrefix}-`));
    const runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(dir, "state.db"),
    });
    let decisions: string[] = [];
    let executions = 0;
    const run = async (workflowId: "deploy" | "destroy", lock: boolean) => {
      decisions = [];
      const { resources } = await collectResourceGraph(
        () => {
          const bucket = new Bucket("bucket", {
            config: {
              Bucket: runPrefix,
              VersioningConfiguration: { Status: "Enabled" },
            },
          });
          if (!lock) return;
          new BucketObjectLockConfiguration("lock", {
            config: { Bucket: bucket.outputRef("Bucket") },
          });
        },
        { scope },
      );
      const shared = {
        executionId: `${workflowId}-${++executions}`,
        resources,
        runtime,
        params: { approval: "all" as const },
        emit: (event: ReconcilerEvent) => {
          if (event.event === "reconciler.deploy.decision") {
            decisions.push(event.decision);
          }
        },
      };
      await (workflowId === "deploy"
        ? runHoldingDeployment({ ...shared, workflowId })
        : runHoldingDeployment({ ...shared, workflowId }));
    };
    const live = async () =>
      (await s3Client().getObjectLockConfiguration({ Bucket: runPrefix }))
        .ObjectLockConfiguration;

    try {
      await run("deploy", true);
      expect(decisions).toEqual(["create", "create"]);
      expect(await live()).toEqual({ ObjectLockEnabled: "Enabled" });

      await run("deploy", true);
      expect(decisions).toEqual(["noop", "noop"]);

      await run("deploy", false);
      expect(await runtime.state.values()).toHaveLength(1);
      expect(await live()).toEqual({ ObjectLockEnabled: "Enabled" });

      // The bucket already has Object Lock, but no default retention.
      await run("deploy", true);
      expect(await runtime.state.values()).toHaveLength(2);
    } finally {
      await run("destroy", true);
    }
    expect(await runtime.state.values()).toHaveLength(0);
    await expect(
      s3Client().headBucket({ Bucket: runPrefix }),
    ).rejects.toMatchObject({ name: "AwsNotFoundError" });
    runtime.close();
    rmSync(dir, { recursive: true });
  });
});
