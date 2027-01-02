import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { collectResourceGraph, type BaseResource } from "@notation/resource";
import { patiently } from "../settle";

type Conflict = {
  /** Starts with `ne2e-`. */
  prefix: string;
  /** Declares the resource that deploy creates, and what it depends on. */
  first: () => BaseResource;
  /**
   * Declares another resource with the key of the first, which a second
   * deployment then tries to create. Takes the params of the first, and must
   * change the others.
   */
  second: (params: Record<string, any>) => BaseResource;
  /** The error of the second deployment, if the provider refuses the create. */
  refusal?: RegExp;
  /** The params of the first that the provider never returns. */
  writeOnly?: readonly string[];
};

/**
 * Creates a resource, then deploys another one with the same key from another
 * app. Checks that the second deploy is refused, and that the first resource
 * stays as it was. Destroys the first deployment by the keys in its state.
 */
export async function expectConflict({
  prefix,
  first,
  second,
  refusal = /Refusing to take over an existing/,
  writeOnly = [],
}: Conflict) {
  const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
  const open = async (app: string, declare: () => BaseResource) => {
    const scope = { app, stage: "e2e" };
    let subject!: BaseResource;
    const { resources } = await collectResourceGraph(
      () => {
        subject = declare();
      },
      { scope },
    );
    const runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(dir, `${app}.db`),
    });
    const deploy = () =>
      runHoldingDeployment({
        workflowId: "deploy",
        executionId: "deploy",
        resources,
        runtime,
      });
    const destroy = () =>
      runHoldingDeployment({
        workflowId: "destroy",
        executionId: "destroy",
        resources,
        runtime,
        params: { approval: "all" },
      });
    return { subject, runtime, deploy, destroy };
  };

  const owner = await open(prefix, first);
  let failure: unknown;
  try {
    await owner.deploy();
    const record = (await owner.runtime.state.get(owner.subject.id))!;
    const read = () =>
      patiently(() =>
        owner.subject.read!(
          owner.subject.keyOf(record.output),
          undefined,
          record.params,
        ),
      );
    const before = await read();
    // A generated read leaves out the inputs that can't change, except the key.
    const { schema } = owner.subject;
    const readable = Object.entries(record.params).filter(([name]) => {
      if (writeOnly.includes(name)) return false;
      const item = schema[name]!;
      return !("immutable" in item && item.immutable) || name in before;
    });
    expect(before).toMatchObject(Object.fromEntries(readable));

    const other = await open(`${prefix}-other`, () => second(record.params));
    try {
      await expect(other.deploy()).rejects.toThrow(refusal);
    } finally {
      other.runtime.close();
    }
    expect(await read()).toEqual(before);
  } catch (error) {
    failure = error;
  }
  try {
    await owner.destroy();
    expect(await owner.runtime.state.values()).toHaveLength(0);
  } catch (cause) {
    throw new AggregateError(
      [cause, ...(failure ? [failure] : [])],
      `Cleanup failed for ${prefix}. Check ${dir}.`,
    );
  } finally {
    owner.runtime.close();
  }
  rmSync(dir, { recursive: true });
  if (failure) throw failure;
}
