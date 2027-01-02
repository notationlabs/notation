import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { collectResourceGraph } from "@notation/resource";
import { ECSService, ECSTaskDefinition } from "src/resources/ecs";
import { ecsClient } from "src/resources/ecs/client";
import { describeE2e, runPrefix } from "../e2e";
import { useCluster } from "../ecs";

describeE2e("ECSTaskDefinition that a service uses", () => {
  const cluster = useCluster();

  it("moves the service to a new revision and deletes the old one", async () => {
    const scope = { app: runPrefix, stage: "e2e" };
    const dir = mkdtempSync(join(tmpdir(), `${runPrefix}-`));
    const runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(dir, "state.db"),
    });
    const { ClusterArn, Subnets } = cluster();
    const declare = async (command: string[]) => {
      let revision!: InstanceType<typeof ECSTaskDefinition>;
      const { resources } = await collectResourceGraph(
        () => {
          revision = new ECSTaskDefinition("web", {
            config: {
              Family: runPrefix,
              RequiresCompatibilities: ["FARGATE"],
              NetworkMode: "awsvpc",
              Cpu: "256",
              Memory: "512",
              ContainerDefinitions: [
                {
                  name: "web",
                  image: "public.ecr.aws/docker/library/busybox:stable",
                  command,
                },
              ],
            },
          });
          new ECSService("service", {
            config: {
              ClusterArn,
              ServiceName: runPrefix,
              TaskDefinition: revision.outputRef("TaskDefinitionArn"),
              LaunchType: "FARGATE",
              DesiredCount: 0,
              NetworkConfiguration: {
                awsvpcConfiguration: { subnets: Subnets },
              },
            },
          });
        },
        { scope },
      );
      return { resources, revision };
    };
    type Graph = Awaited<ReturnType<typeof declare>>;
    const run = async (workflowId: "deploy" | "destroy", graph: Graph) => {
      const options = {
        executionId: crypto.randomUUID(),
        resources: graph.resources,
        runtime,
      };
      await (workflowId === "deploy"
        ? runHoldingDeployment({ ...options, workflowId })
        : runHoldingDeployment({
            ...options,
            workflowId,
            params: { approval: "all" },
          }));
      const record = await runtime.state.get(graph.revision.id);
      return record?.output.TaskDefinitionArn as string | undefined;
    };
    const statusOf = async (taskDefinition: string) => {
      const answer = await ecsClient().describeTaskDefinition({
        taskDefinition,
      });
      return answer.taskDefinition?.status;
    };
    const serviceRevision = async () => {
      const { services } = await ecsClient().describeServices({
        cluster: ClusterArn,
        services: [runPrefix],
      });
      return services?.[0]?.taskDefinition;
    };

    const changed = await declare(["sleep", "90"]);
    try {
      const old = (await run("deploy", await declare(["sleep", "60"])))!;
      expect(await serviceRevision()).toBe(old);

      const current = (await run("deploy", changed))!;
      expect(current).not.toBe(old);
      expect(await serviceRevision()).toBe(current);
      expect(await statusOf(current)).toBe("ACTIVE");
      expect(await statusOf(old)).toBe("DELETE_IN_PROGRESS");
    } finally {
      await run("destroy", changed);
      expect(await runtime.state.values()).toHaveLength(0);
      runtime.close();
    }
    rmSync(dir, { recursive: true });
  });
});
