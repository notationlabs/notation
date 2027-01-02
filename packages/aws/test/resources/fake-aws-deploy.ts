import { createRequire } from "node:module";
import { STSClient } from "@aws-sdk/client-sts";
import { vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph, type BaseResource } from "@notation/resource";

type Registry = Parameters<typeof createResourceRegistry>[0];
type Call = [call: string, input: Record<string, any>];

/** The error that an AWS SDK client throws for `code`. */
export const awsError = (code: string, message = code, httpStatusCode = 400) =>
  Object.assign(new Error(message), {
    name: code,
    $metadata: { httpStatusCode },
  });

/** Loads the SDK that a Blueprints package uses, such as `elasticache`. */
export function sdkClient(service: string, name: string) {
  const require = createRequire(import.meta.url);
  return createRequire(require.resolve(`@notation/blueprints-aws-${service}`))(
    `@aws-sdk/client-${service}`,
  )[name];
}

/**
 * Runs whole deploys against a fake API, because the engine decides what an
 * interrupted create owns, and what a resource receives of a credential. The
 * fake replaces the `send` of the SDK's client, so that errors are matched as
 * those of AWS are. Waits between attempts take no time.
 */
export function fakeDeploys(
  Client: { prototype: { send: unknown } },
  classes: Registry,
  answers: Record<string, (input: any) => unknown>,
) {
  vi.stubEnv("AWS_PROFILE", undefined);
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
  // Deploy checks the account with the built package, which shares this client.
  vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
    Account: "123456789012",
    Arn: "arn:aws:iam::123456789012:user/test",
  }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

  const scope = { app: "shop", stage: "dev" };
  const runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  const writes: Call[] = [];
  const events: unknown[] = [];
  let executions = 0;
  vi.spyOn(Client.prototype as any, "send").mockImplementation((async (
    command: any,
  ) => {
    const call = command.constructor.name.replace(/Command$/, "");
    if (!/^(BatchGet|Get|List|Describe)/.test(call)) {
      writes.push([call, structuredClone(command.input)]);
    }
    const answer = answers[call];
    if (!answer) throw new Error(`The fake has no ${call}`);
    return structuredClone((await answer(command.input)) ?? {});
  }) as never);

  async function run(
    workflowId: "deploy" | "destroy",
    declare: () => void,
    params: { driftDetection?: boolean } = {},
  ) {
    const { resources } = await collectResourceGraph(declare, { scope });
    let waiting = false;
    let done = false;
    const options = {
      runtime,
      resources,
      registry: createResourceRegistry(classes),
      emit: (event: { event: string }) => {
        waiting = event.event === "reconciler.operation.waiting";
        events.push(event);
      },
      executionId: `${workflowId}-${++executions}`,
    };
    const finished = (
      workflowId === "deploy"
        ? runHoldingDeployment({ ...options, workflowId, params })
        : runHoldingDeployment({
            ...options,
            workflowId,
            params: { approval: "all" },
          })
    ).finally(() => {
      done = true;
    });
    // A rejection is reported by the `await` below.
    finished.catch(() => {});
    // The clock runs fast only while an operation waits.
    while (!done) {
      await vi.advanceTimersByTimeAsync(waiting ? 60_000 : 5);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await finished;
  }

  return {
    runtime,
    events,
    /** Undoes what this function replaced. Call it after each test. */
    restore() {
      runtime.close();
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    },
    deploy: (
      declare: () => BaseResource | void,
      params?: { driftDetection?: boolean },
    ) => run("deploy", () => void declare(), params),
    destroy: () => run("destroy", () => {}),
    /** Returns the calls that could change something since the last time. */
    takeWrites: () => writes.splice(0),
  };
}
