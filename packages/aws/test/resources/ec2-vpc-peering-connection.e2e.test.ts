import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { collectResourceGraph } from "@notation/resource";
import {
  EC2VpcPeeringConnection,
  type EC2VpcPeeringConnectionCreateParams,
  type EC2VpcPeeringConnectionInstance,
} from "src/resources/ec2";
import { ec2Client } from "src/resources/ec2/client";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example } from "./ec2-vpc-peering-connection.example";

describeE2e("EC2VpcPeeringConnection", () => {
  useVpcSlot(2);

  testLifecycle(EC2VpcPeeringConnection, runPrefix, example);

  it("leaves an active connection of another deployment alone, and destroys a rejected one", async () => {
    const dir = mkdtempSync(join(tmpdir(), `${runPrefix}-`));
    const open = async (
      app: string,
      declare: () => EC2VpcPeeringConnectionInstance,
    ) => {
      const scope = { app, stage: "e2e" };
      let subject!: EC2VpcPeeringConnectionInstance;
      const { resources } = await collectResourceGraph(
        () => void (subject = declare()),
        { scope },
      );
      const runtime = new NodeDurableRuntime({
        deployment: scope,
        databasePath: join(dir, `${app}.db`),
      });
      const options = { resources, runtime };
      return {
        runtime,
        record: () => runtime.state.get(subject.id),
        deploy: () =>
          runHoldingDeployment({
            ...options,
            workflowId: "deploy",
            executionId: "deploy",
          }),
        destroy: () =>
          runHoldingDeployment({
            ...options,
            workflowId: "destroy",
            executionId: "destroy",
            params: { approval: "all" },
          }),
      };
    };
    const ec2 = ec2Client();
    const statusOf = async (id: string) => {
      const { VpcPeeringConnections } = await ec2.describeVpcPeeringConnections(
        { VpcPeeringConnectionIds: [id] },
      );
      return VpcPeeringConnections?.[0]?.Status?.Code;
    };
    const waitFor = (id: string, code: string) =>
      expect
        .poll(() => statusOf(id), { timeout: 60_000, interval: 1_000 })
        .toBe(code);

    const owner = await open(
      runPrefix,
      () => new EC2VpcPeeringConnection("first", example(runPrefix)),
    );
    try {
      await owner.deploy();
      const { output, params } = (await owner.record())!;
      const key = output as { VpcPeeringConnectionId: string };
      const id = key.VpcPeeringConnectionId;
      await ec2.acceptVpcPeeringConnection(key);
      await waitFor(id, "active");

      const { Tags: _, ...config } =
        params as EC2VpcPeeringConnectionCreateParams;
      const other = await open(
        `${runPrefix}-other`,
        () => new EC2VpcPeeringConnection("second", { config }),
      );
      try {
        await expect(other.deploy()).rejects.toThrow(/doesn't take it over/);
        await other.destroy();
      } finally {
        other.runtime.close();
      }
      expect(await statusOf(id)).toBe("active");

      // EC2 refuses to delete a connection that was rejected.
      await ec2.deleteVpcPeeringConnection(key);
      await waitFor(id, "deleted");
      const { VpcPeeringConnection } =
        await ec2.createVpcPeeringConnection(config);
      const second = VpcPeeringConnection.VpcPeeringConnectionId!;
      await waitFor(second, "pending-acceptance");
      await ec2.rejectVpcPeeringConnection({ VpcPeeringConnectionId: second });
      await waitFor(second, "rejected");
      await new EC2VpcPeeringConnection("rejected", { config }).delete(
        { VpcPeeringConnectionId: second },
        {} as any,
      );
    } finally {
      await owner.destroy();
      expect(await owner.runtime.state.values()).toHaveLength(0);
      owner.runtime.close();
    }
    rmSync(dir, { recursive: true });
  });
});
