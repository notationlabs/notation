import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { collectResourceGraph } from "@notation/resource";
import { EC2PlacementGroup } from "src/resources/ec2";
import { ec2Client } from "src/resources/ec2/client";
import { describeE2e, runPrefix } from "../e2e";

describeE2e("EC2PlacementGroup that nothing uses", () => {
  it("is replaced under the same name", async () => {
    const scope = { app: runPrefix, stage: "e2e" };
    const dir = mkdtempSync(join(tmpdir(), `${runPrefix}-`));
    const runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(dir, "state.db"),
    });
    const declare = async (Strategy: "spread" | "cluster") => {
      const config = { GroupName: runPrefix, Strategy };
      const { resources } = await collectResourceGraph(
        () => void new EC2PlacementGroup("group", { config }),
        { scope },
      );
      return resources;
    };
    const groups = async () => {
      const { PlacementGroups } = await ec2Client().describePlacementGroups({});
      return (PlacementGroups ?? []).filter(
        ({ GroupName }) => GroupName === runPrefix,
      );
    };
    const executionId = () => crypto.randomUUID();
    const deploy = async (strategy: "spread" | "cluster") => {
      await runHoldingDeployment({
        workflowId: "deploy",
        executionId: executionId(),
        resources: await declare(strategy),
        runtime,
      });
      const [group, ...others] = await groups();
      expect(others).toEqual([]);
      expect(group).toMatchObject({ Strategy: strategy, State: "available" });
      return group!.GroupId;
    };

    try {
      const old = await deploy("spread");
      expect(await deploy("cluster")).not.toBe(old);
    } finally {
      await runHoldingDeployment({
        workflowId: "destroy",
        executionId: executionId(),
        resources: await declare("cluster"),
        runtime,
        params: { approval: "all" },
      });
      runtime.close();
    }
    expect(await groups()).toEqual([]);
    rmSync(dir, { recursive: true });
  });
});
