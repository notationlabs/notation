import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { collectResourceGraph, type BaseResource } from "@notation/resource";

type LiveDeployment = {
  /** The directory of the state. */
  dir: string;
  /** Deploys what `declare` declares. */
  deploy: (declare: () => unknown) => Promise<void>;
  /** The key of a resource that was deployed, from its record in the state. */
  key: (resource: BaseResource) => Promise<Record<string, string>>;
  /** Reads a resource that was deployed from the provider. */
  read: (resource: BaseResource) => Promise<object>;
};

/**
 * Runs `test` with a deployment of its own, and then destroys what its state
 * records, which `declare` has to declare. `prefix` starts with `ne2e-`. Keeps
 * the state if the destroy fails.
 */
export async function withDeployment(
  prefix: string,
  declare: () => unknown,
  test: (deployment: LiveDeployment) => Promise<void>,
): Promise<void> {
  const scope = { app: prefix, stage: "e2e" };
  const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
  const runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: join(dir, "state.db"),
  });
  const options = async (declare: () => unknown) => {
    const { resources } = await collectResourceGraph(() => void declare(), {
      scope,
    });
    return { executionId: crypto.randomUUID(), resources, runtime };
  };
  const recordOf = async ({ id }: BaseResource) => {
    const record = await runtime.state.get(id);
    if (!record) throw new Error(`The state has no record of ${id}`);
    return record;
  };
  const key: LiveDeployment["key"] = async (resource) =>
    resource.keyOf((await recordOf(resource)).output) as Record<string, string>;
  let failure: unknown;
  try {
    await test({
      dir,
      deploy: async (declare) =>
        void (await runHoldingDeployment({
          ...(await options(declare)),
          workflowId: "deploy",
        })),
      key,
      read: async (resource) => {
        const { params } = await recordOf(resource);
        return resource.read!(await key(resource), undefined, params);
      },
    });
  } catch (error) {
    failure = error;
  }
  try {
    await runHoldingDeployment({
      ...(await options(declare)),
      workflowId: "destroy",
      params: { approval: "all" },
    });
    expect(await runtime.state.values()).toHaveLength(0);
  } catch (cause) {
    throw new AggregateError(
      [cause, ...(failure ? [failure] : [])],
      `Cleanup failed for ${prefix}. Check ${dir}.`,
    );
  } finally {
    runtime.close();
  }
  rmSync(dir, { recursive: true });
  if (failure) throw failure;
}

type Refusal = {
  /** Starts with `ne2e-`. */
  prefix: string;
  /** Declares the resource that deploy creates, and what it depends on. */
  before: () => BaseResource;
  /** Declares it again, with a change that only a replacement can make. */
  after: () => BaseResource;
  /** Part of the error that refuses the replacement. */
  refusal: string;
};

/**
 * Creates a resource, then deploys a change that would replace it. Checks that
 * deploy refuses the change, and that the resource stays as it was.
 */
export function expectReplaceRefused({
  prefix,
  before,
  after,
  refusal,
}: Refusal): Promise<void> {
  return withDeployment(prefix, before, async ({ deploy, read }) => {
    let subject!: BaseResource;
    await deploy(() => (subject = before()));
    const live = await read(subject);
    await expect(deploy(after)).rejects.toThrow(refusal);
    expect(await read(subject)).toEqual(live);
  });
}
