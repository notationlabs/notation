import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STSClient } from "@aws-sdk/client-sts";
import { AwsError } from "@notation/blueprints-aws-ecs";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createPlan } from "@notation/reconciler";
import { collectResourceGraph, hideSensitive } from "@notation/resource";
import {
  ECSCluster,
  ECSDaemonTaskDefinition,
  ECSTaskDefinition,
} from "src/resources/ecs";
import { ecsClient } from "src/resources/ecs/client";
import { awsSession } from "../aws-session";

type Containers = ConstructorParameters<
  typeof ECSTaskDefinition
>[1]["config"]["ContainerDefinitions"];

const scope = { app: "shop", stage: "dev" };
const hash = {
  $sensitive: expect.stringMatching(/^scrypt:[0-9a-f]{32}$/),
};
const hidden = { $hidden: true };

const task = (ContainerDefinitions: Containers, id = "task") =>
  new ECSTaskDefinition(id, {
    config: { Family: "web", ContainerDefinitions },
  });

const container = (password: string, token = "private-token") => ({
  name: "web",
  environment: [
    { name: "STAGE", value: "1" },
    { name: "PASSWORD", value: password },
  ],
  logConfiguration: {
    logDriver: "splunk" as const,
    options: { mode: "non-blocking", "splunk-token": token },
  },
});

const hide = (definition: InstanceType<typeof ECSTaskDefinition>) =>
  hideSensitive(definition, definition.config);

describe("the containers of a task definition", () => {
  it("hides each value, except for the log options that can't be secret", () => {
    const declared = hide(task([container("private-password")]));
    expect(declared.ContainerDefinitions).toEqual([
      {
        name: "web",
        environment: [
          { name: "STAGE", value: hash },
          { name: "PASSWORD", value: hash },
        ],
        logConfiguration: {
          logDriver: "splunk",
          options: { mode: "non-blocking", "splunk-token": hash },
        },
      },
    ]);
    expect(hide(task([container("private-password")], "other"))).not.toEqual(
      declared,
    );
  });

  it("hides a value under a misspelt name", () => {
    const entry = { name: "KEY", value: "private-a", Value: "private-b" };
    const config = hide(task([{ name: "web", environment: [entry] }]));
    expect(JSON.stringify(config)).not.toContain("private-");
  });

  it.each([
    [
      { environment: [{ name: "PORT", value: 424242 }] },
      "0.environment.0.value: Invalid sensitive value",
    ],
    [
      { environment: "private-424242" },
      "0.environment: Invalid sensitive value",
    ],
    [
      { logConfiguration: { logDriver: "splunk", options: "private-424242" } },
      "0.logConfiguration.options: Invalid sensitive value",
    ],
    [{ image: 7 }, "0.image: Invalid type: Expected string but received 7"],
  ])("refuses %j without a sensitive value in the error", (member, message) => {
    const declare = () => task([{ name: "web", ...member } as never]);
    expect(declare).toThrow(message);
    expect(declare).not.toThrow(/424242/);
  });
});

describe("a deployment", () => {
  let dir: string;
  let runtime: NodeDurableRuntime;
  let events: unknown[];
  let sent: any[];
  let executions = 0;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ecs-values-"));
    runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(dir, "state.db"),
    });
    events = [];
    sent = [];
    vi.stubEnv("AWS_PROFILE", undefined);
    vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
    // Deploy checks the account with the built package, which shares this client.
    vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
      Account: "123456789012",
      Arn: "arn:aws:iam::123456789012:user/test",
    }));
    const ecs = ecsClient();
    const register = (input: any) => {
      sent.push(input);
      return `arn:task:${sent.length}`;
    };
    const fake = (name: string, answer: (input: any) => unknown) =>
      vi
        .spyOn(ecs as any, name)
        .mockImplementation(async (input) => answer(input));
    fake("registerTaskDefinition", (input) => ({
      taskDefinition: { taskDefinitionArn: register(input) },
    }));
    fake("registerDaemonTaskDefinition", (input) => ({
      daemonTaskDefinitionArn: register(input),
    }));
    fake("describeTaskDefinition", ({ taskDefinition }) => ({
      taskDefinition: {
        taskDefinitionArn: taskDefinition,
        status: "ACTIVE",
        // A read must not pass these on.
        containerDefinitions: sent.at(-1).containerDefinitions,
      },
      tags: [],
    }));
    fake("describeDaemonTaskDefinition", () => ({
      daemonTaskDefinition: {
        status: "ACTIVE",
        containerDefinitions: sent.at(-1).containerDefinitions,
      },
    }));
    fake("listTagsForResource", () => ({ tags: [] }));
    fake("deregisterTaskDefinition", () => ({}));
    fake("deleteTaskDefinitions", () => ({ failures: [] }));
  });

  afterEach(() => {
    runtime.close();
    rmSync(dir, { recursive: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const graph = async (declare: () => unknown) =>
    (await collectResourceGraph(() => void declare(), { scope })).resources;
  const plan = async (declare: () => unknown) =>
    createPlan({
      ...awsSession,
      ...scope,
      resources: await graph(declare),
      state: runtime.state,
      emit: (event) => void events.push(event),
    });
  const deploy = async (declare: () => unknown) =>
    runHoldingDeployment({
      workflowId: "deploy",
      executionId: `deploy-${++executions}`,
      resources: await graph(declare),
      runtime,
      emit: (event) => void events.push(event),
    });
  /** The files of the state and the journal, and every event. */
  const recorded = () =>
    readdirSync(dir)
      .map((file) => readFileSync(join(dir, file), "latin1"))
      .join("\n") + JSON.stringify(events);

  it("sends the values, and registers a revision when one changes", async () => {
    const first = container("private-password");
    await deploy(() => task([first]));
    expect(sent).toHaveLength(1);
    expect(sent[0].containerDefinitions).toEqual([first]);

    const same = await plan(() => task([first]));
    expect(same.nodes[0]!.decision).toBe("noop");

    for (const [changed, field] of [
      [
        container("private-other"),
        "ContainerDefinitions.0.environment.1.value",
      ],
      [
        container("private-other", "private-new"),
        "ContainerDefinitions.0.logConfiguration.options.splunk-token",
      ],
    ] as const) {
      const change = await plan(() => task([changed]));
      expect(change.nodes[0]).toMatchObject({
        decision: "replace",
        changes: [{ field, before: hidden, after: hidden }],
      });
      expect(JSON.stringify(change)).not.toContain("private-");
      await deploy(() => task([changed]));
      expect(sent.at(-1).containerDefinitions).toEqual([changed]);
    }
    expect(sent).toHaveLength(3);

    expect(recorded()).toContain("PASSWORD");
    expect(recorded()).not.toContain("private-");
  });

  it("removes the values from an error of ECS", async () => {
    vi.spyOn(ecsClient(), "registerTaskDefinition").mockRejectedValue(
      new AwsError({
        service: "ecs",
        call: "RegisterTaskDefinition",
        code: "ClientException",
        status: 400,
        message: "Bad value private-password, 1, in log option 10.",
        cause: new Error("private-token"),
      } as never),
    );
    const failure: any = await deploy(() =>
      task([container("private-password")]),
    ).catch((error) => error);
    expect(failure.message).toContain(
      "Bad value <hidden>, <hidden>, in log option 10.",
    );
    expect(recorded()).not.toContain("private-");
  });

  it("hides the value of a ref once deploy knows it", async () => {
    const withCluster = () => {
      const cluster = new ECSCluster("cluster", {
        config: { ClusterName: "shop" },
      });
      const arn = cluster.outputRef("ClusterArn");
      task([
        {
          name: "web",
          environment: [
            { name: "CLUSTER", value: arn },
            {
              name: arn.map(() => "URL"),
              value: arn.map((value) => `private-${value}`),
            },
          ],
        },
        // A ref can also give a whole container.
        arn.map((value) => container(`private-${value}`)),
      ]);
    };
    const resources = await graph(withCluster);
    const [cluster, definition] = resources;
    const unknown = { $unknown: "after-apply" };
    expect((await definition!.planParams()).ContainerDefinitions).toEqual([
      {
        name: "web",
        environment: [
          { name: "CLUSTER", value: unknown },
          { name: unknown, value: unknown },
        ],
      },
      unknown,
    ]);

    cluster!.setOutput({ ClusterArn: "arn:cluster" });
    const params = await definition!.getParams();
    expect(JSON.stringify(hideSensitive(definition!, params))).not.toMatch(
      /arn:cluster|private-/,
    );
    await definition!.create(params, {} as never);
    expect(sent[0].containerDefinitions).toEqual([
      {
        name: "web",
        environment: [
          { name: "CLUSTER", value: "arn:cluster" },
          { name: "URL", value: "private-arn:cluster" },
        ],
      },
      container("private-arn:cluster"),
    ]);
  });

  it("hides the values of a daemon", async () => {
    const definition = { ...container("private-password"), image: "web" };
    const daemon = () =>
      new ECSDaemonTaskDefinition("daemon", {
        config: { Family: "web", ContainerDefinitions: [definition] },
      });
    await deploy(daemon);
    expect(sent[0].containerDefinitions).toEqual([definition]);
    expect((await plan(daemon)).nodes[0]!.decision).toBe("noop");
    expect(recorded()).not.toContain("private-");
  });
});
