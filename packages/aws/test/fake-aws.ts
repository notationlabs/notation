import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  createPlan,
  createResourceRegistry,
  type ReconcilerEvent,
} from "@notation/reconciler";
import { collectResourceGraph, type ResourceClass } from "@notation/resource";
import { awsSession } from "./aws-session";

const scope = { app: "shop", stage: "dev" };

/** An error as a client of the AWS SDK throws it. */
export const refusal = (name: string, status = 400, message = name) =>
  Object.assign(new Error(message), {
    name,
    $metadata: { httpStatusCode: status },
  });

/**
 * Runs whole deploys against a fake service, because the engine decides what an
 * interrupted create owns. The fake replaces the `send` of the SDK's client,
 * so that the errors are matched as those of the service are.
 */
export function useFakeAws(options: {
  /** The SDK's client, whose `send` is replaced. */
  client: { prototype: any };
  /** The classes of resources that a deploy can find only in state. */
  classes: ResourceClass<any, any, any>[];
  /** Answers each call by its name, such as `GetUser`. */
  answers: Record<string, (input: any) => unknown>;
}) {
  const aws = {
    calls: [] as [name: string, input: any][],
    events: [] as ReconcilerEvent[],
    /** The directory of the state. */
    dir: "",
    /** The calls that change something, by name. */
    writes: () =>
      aws.calls
        .map(([name]) => name)
        .filter((name) => !/^(Get|List|Describe)/.test(name)),
    deploy: (declare: () => void) => run("deploy", declare),
    destroy: () => run("destroy", () => {}),
    plan: async (declare: () => void) => {
      const { resources } = await collectResourceGraph(declare, { scope });
      return createPlan({
        ...awsSession,
        ...scope,
        resources,
        registry: createResourceRegistry(options.classes),
        state: runtime.state,
        emit: (event) => void aws.events.push(event),
      });
    },
  };
  let runtime: NodeDurableRuntime;
  let executions = 0;

  async function run(workflowId: "deploy" | "destroy", declare: () => void) {
    const { resources } = await collectResourceGraph(declare, { scope });
    const shared = {
      runtime,
      resources,
      registry: createResourceRegistry(options.classes),
      emit: (event: ReconcilerEvent) => void aws.events.push(event),
      executionId: `${workflowId}-${++executions}`,
    };
    await (workflowId === "deploy"
      ? runHoldingDeployment({
          ...shared,
          workflowId,
          params: { approval: "all" },
        })
      : runHoldingDeployment({
          ...shared,
          workflowId,
          params: { approval: "all" },
        }));
  }

  beforeEach(() => {
    vi.stubEnv("AWS_PROFILE", undefined);
    vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
    // Deploy checks the account with the built package, which shares this client.
    vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
      Account: "123456789012",
      Arn: "arn:aws:iam::123456789012:user/test",
    }));
    aws.calls = [];
    aws.events = [];
    aws.dir = mkdtempSync(join(tmpdir(), "fake-aws-"));
    runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(aws.dir, "state.db"),
    });
    vi.spyOn(options.client.prototype, "send").mockImplementation((async (
      command: any,
    ) => {
      const name = command.constructor.name.replace(/Command$/, "");
      const answer = options.answers[name];
      if (!answer) throw new Error(`The fake has no ${name}`);
      aws.calls.push([name, command.input]);
      return structuredClone(answer(command.input) ?? {});
    }) as any);
  });

  afterEach(() => {
    runtime.close();
    rmSync(aws.dir, { recursive: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  return aws;
}
