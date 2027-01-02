import { createRequire } from "node:module";
import { STSClient } from "@aws-sdk/client-sts";
import { vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph, type ResourceClass } from "@notation/resource";

const require = createRequire(import.meta.url);
const scope = { app: "shop", stage: "dev" };

/** An error as the SDK throws it, so that it's matched as the service's own. */
export const refusal = (code: string, status = 400, message = code) =>
  Object.assign(new Error(message), {
    name: code,
    $metadata: { httpStatusCode: status },
  });

/**
 * Runs whole deploys against a fake of one AWS service, because the engine
 * decides what an interrupted create owns. `answers` has a function for each
 * call, and replaces the `send` of the SDK's client.
 */
export function fakeDeploys(
  service: string,
  clientName: string,
  answers: Record<string, (input: any) => unknown>,
  classes: ResourceClass<any, any, any>[],
) {
  const sdk = createRequire(
    require.resolve(`@notation/blueprints-aws-${service}`),
  )(`@aws-sdk/client-${service}`);
  vi.stubEnv("AWS_PROFILE", undefined);
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
  // Deploy checks the account with the built package, which shares this client.
  vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
    Account: "123456789012",
    Arn: "arn:aws:iam::123456789012:user/test",
  }));
  const writes: [call: string, input: any][] = [];
  vi.spyOn(sdk[clientName].prototype, "send").mockImplementation((async (
    command: any,
  ) => {
    const call = command.constructor.name.replace(/Command$/, "");
    if (!/^(Get|List|Describe)/.test(call)) {
      writes.push([call, structuredClone(command.input)]);
    }
    const answer = answers[call];
    if (!answer) throw new Error(`The fake has no answer for ${call}`);
    return structuredClone(answer(command.input) ?? {});
  }) as any);

  const runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  const events: unknown[] = [];
  let executions = 0;
  const run = async (
    workflowId: "deploy" | "destroy",
    declare: () => void,
    params: { driftDetection?: boolean } = {},
  ) => {
    const { resources } = await collectResourceGraph(declare, { scope });
    const options = {
      runtime,
      resources,
      registry: createResourceRegistry(classes),
      emit: (event: unknown) => void events.push(event),
      executionId: `${workflowId}-${++executions}`,
    };
    await (workflowId === "deploy"
      ? runHoldingDeployment({ ...options, workflowId, params })
      : runHoldingDeployment({
          ...options,
          workflowId,
          params: { approval: "all" },
        }));
  };
  return {
    /** Each call that isn't a read, with its input. */
    writes,
    calls: () => writes.map(([call]) => call),
    deploy: (declare: () => void) => run("deploy", declare),
    /** A deploy that also reads what was changed outside it. */
    deployWithDrift: (declare: () => void) =>
      run("deploy", declare, { driftDetection: true }),
    destroy: () => run("destroy", () => {}),
    /** What state holds of each resource, whose ID ends in the given one. */
    record: async (id: string): Promise<any> =>
      (await runtime.state.values()).find((record) =>
        record.id.endsWith(`:${id}`),
      ),
    /** All that deploy reported, as text. */
    reported: () => JSON.stringify(events),
    close: () => {
      runtime.close();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    },
  };
}
