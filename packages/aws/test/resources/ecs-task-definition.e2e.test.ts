import { randomBytes } from "node:crypto";
import { globSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ecsClient } from "src/resources/ecs/client";
import { ECSTaskDefinition } from "src/resources/ecs/ecs-task-definition";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix, useProject } from "../e2e";
import { example } from "./ecs-task-definition.example";

describeE2e("ECSTaskDefinition", () => {
  testLifecycle(ECSTaskDefinition, runPrefix, example);
});

describeE2e("The values of an ECSTaskDefinition", () => {
  const project = useProject();
  const family = `${runPrefix}-values`;
  afterEach(() => void vi.unstubAllEnvs());

  const activeRevisions = async () => {
    const { taskDefinitionArns } = await ecsClient().listTaskDefinitions({
      familyPrefix: family,
    });
    return taskDefinitionArns ?? [];
  };

  /** What the CLI wrote to disk for the deployment: state and journal. */
  const stateFiles = () =>
    globSync(join(project.root, ".notation/**/*"))
      .filter((file) => statSync(file).isFile())
      .map((file) => readFileSync(file, "latin1"))
      .join("\n");

  it("reach ECS, and never the state, a plan or the output", async () => {
    project.write(
      "infra/main.ts",
      `import { ECSTaskDefinition } from "@notation/aws/resources/ecs";
import { lambda } from "@notation/aws/resources";

const role = new lambda.LambdaIamRole("execution");

export const task = new ECSTaskDefinition("task", {
  config: {
    Family: "${family}",
    RequiresCompatibilities: ["FARGATE"],
    NetworkMode: "awsvpc",
    Cpu: "256",
    Memory: "512",
    ExecutionRoleArn: role.outputRef("Arn"),
    ContainerDefinitions: [
      {
        name: "web",
        image: "public.ecr.aws/docker/library/busybox:stable",
        environment: [{ name: "PASSWORD", value: process.env.E2E_PASSWORD ?? "" }],
        secrets: [{ name: "API_KEY", valueFrom: "${runPrefix}-api-key" }],
        logConfiguration: {
          logDriver: "awslogs",
          options: {
            "awslogs-group": "/ecs/${family}",
            "awslogs-region": "eu-west-2",
            "awslogs-stream-prefix": "web",
          },
        },
      },
      {
        name: "worker",
        image: "public.ecr.aws/docker/library/busybox:stable",
        logConfiguration: {
          logDriver: "splunk",
          options: {
            "splunk-url": "https://splunk.example.com:8088",
            "splunk-token": process.env.E2E_TOKEN ?? "",
          },
        },
      },
    ],
  },
});
`,
    );
    const secrets: string[] = [];
    const change = (variable: string) => {
      const value = randomBytes(12).toString("hex");
      secrets.push(value);
      vi.stubEnv(variable, value);
      return value;
    };
    const printed: string[] = [];
    const run = async (command: "plan" | "deploy" | "destroy") => {
      const output = await project.notation(command);
      printed.push(output);
      return output;
    };
    const live = async () => {
      const arns = await activeRevisions();
      expect(arns).toHaveLength(1);
      const { taskDefinition } = await ecsClient().describeTaskDefinition({
        taskDefinition: arns[0]!,
      });
      const [web, worker] = taskDefinition!.containerDefinitions!;
      return { arn: arns[0]!, web: web!, worker: worker! };
    };

    const password = change("E2E_PASSWORD");
    const token = change("E2E_TOKEN");
    await run("plan");
    await run("deploy");
    const first = await live();
    expect(first.web).toMatchObject({
      environment: [{ name: "PASSWORD", value: password }],
      secrets: [{ name: "API_KEY", valueFrom: `${runPrefix}-api-key` }],
      logConfiguration: {
        logDriver: "awslogs",
        options: { "awslogs-group": `/ecs/${family}` },
      },
    });
    expect(first.worker.logConfiguration?.options).toMatchObject({
      "splunk-token": token,
    });

    // Another process computes the same hashes, so nothing changes.
    await run("deploy");
    expect((await live()).arn).toBe(first.arn);

    const changedPassword = change("E2E_PASSWORD");
    expect(await run("plan")).toContain("ContainerDefinitions.0.environment");
    await run("deploy");
    const second = await live();
    expect(second.arn).not.toBe(first.arn);
    expect(second.web.environment).toEqual([
      { name: "PASSWORD", value: changedPassword },
    ]);

    const changedToken = change("E2E_TOKEN");
    await run("deploy");
    const third = await live();
    expect(third.arn).not.toBe(second.arn);
    expect(third.worker.logConfiguration?.options).toMatchObject({
      "splunk-token": changedToken,
    });

    await ecsClient().tagResource({
      resourceArn: third.arn,
      tags: [{ key: "added", value: "outside" }],
    });
    expect(await run("plan")).toContain("added");
    await run("deploy");

    const state = stateFiles();
    // The search finds what the state does hold.
    expect(state).toContain("PASSWORD");
    expect(state).toContain(`/ecs/${family}`);
    await run("destroy");
    expect(await activeRevisions()).toEqual([]);
    const everything = [state, stateFiles(), ...printed].join("\n");
    for (const secret of secrets) {
      for (const encoding of ["utf8", "base64"] as const) {
        const text = Buffer.from(secret).toString(encoding);
        expect(everything.includes(text)).toBe(false);
      }
    }
  });
});
