import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  AwsError,
  AwsNetworkError,
  type ErrorKind,
} from "@notation/blueprints-aws-sns";
import {
  createResourceRegistry,
  type ReconcilerEventEmitter,
} from "@notation/reconciler";
import { collectResourceGraph, type BaseResource } from "@notation/resource";

type Answers = Record<string, (input: any) => unknown>;
type Call = [method: string, input: any];

/**
 * Runs whole deploys of one resource against a fake client, because the engine
 * decides what is a change, what is drift and what an interrupted create owns.
 * Call it once at the top of a test file.
 */
export function fakeDeploys<C extends object>(
  Resource: new (id: string, options: { config: C }) => BaseResource,
  client: () => object,
  answers: Answers,
) {
  const scope = { app: "shop", stage: "dev" };
  let runtime: NodeDurableRuntime;
  let executions: number;
  let calls: Call[] = [];
  /** Runs before the answer of a method. It can throw in its place. */
  const before: Answers = {};
  /** Runs after the answer of a method, such as to lose it. */
  const after: Answers = {};

  beforeEach(() => {
    vi.stubEnv("AWS_PROFILE", undefined);
    vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
    // Deploy checks the account with the built package, which shares this client.
    vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
      Account: "123456789012",
      Arn: "arn:aws:iam::123456789012:user/test",
    }));
    runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: ":memory:",
    });
    executions = 0;
    for (const hooks of [before, after]) {
      for (const method of Object.keys(hooks)) delete hooks[method];
    }
    for (const [method, answer] of Object.entries(answers)) {
      vi.spyOn(client() as any, method).mockImplementation(
        async (input: any) => {
          calls.push([method, structuredClone(input)]);
          before[method]?.(input);
          const result = structuredClone(answer(input) ?? {});
          after[method]?.(input);
          return result;
        },
      );
    }
  });

  afterEach(() => {
    runtime.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function run(workflowId: "deploy" | "destroy", config?: C) {
    calls = [];
    const { resources } = await collectResourceGraph(
      () => {
        if (config) new Resource("subject", { config });
      },
      { scope },
    );
    const decisions: string[] = [];
    const emit: ReconcilerEventEmitter = (event) => {
      if (event.event === "reconciler.deploy.decision") {
        decisions.push(event.decision);
      }
    };
    const options = {
      runtime,
      resources,
      registry: createResourceRegistry([Resource as any]),
      emit,
      executionId: `${workflowId}-${++executions}`,
    };
    await (workflowId === "deploy"
      ? runHoldingDeployment({ ...options, workflowId })
      : runHoldingDeployment({
          ...options,
          workflowId,
          params: { approval: "all" },
        }));
    return decisions[0];
  }

  return {
    before,
    after,
    /** Returns what deploy decided to do with the resource. */
    deploy: (config: C) => run("deploy", config),
    destroy: () => run("destroy"),
    /** The calls of the last run that change something. */
    writes: () =>
      calls.filter(([method]) => !/^(describe|get|list)/.test(method)),
  };
}

export function awsError(
  service: string,
  call: string,
  code: string,
  kind: ErrorKind,
  message = code,
) {
  const details = { code, status: 400 };
  return new AwsError({
    service,
    call,
    message,
    ...details,
    matched: { kind, ...details },
  });
}

/** What a client throws when no answer arrives. */
export const lostReply = (service: string, call: string) =>
  new AwsNetworkError({ service, call, message: "socket hang up" });
