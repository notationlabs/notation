import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  getOperationState,
  type ReconcilerEventEmitter,
} from "@notation/reconciler";
import {
  collectResourceGraph,
  ResourceNotFoundError,
  type BaseResource,
} from "@notation/resource";

type Example<Config> = {
  config: Config;
  changed: Config;
  /** A different mutable value to write outside deploy before checking drift repair. */
  drift?: Config;
  /** Set to false when deletion and recreation are unsafe. */
  recreate?: boolean;
};

type Constructor<Config> = new (
  id: string,
  options: { config: Config },
) => BaseResource;

export function testLifecycle<Config>(
  Resource: Constructor<Config>,
  prefix: string,
  example: Example<NoInfer<Config>>,
) {
  it("deploys, reconciles and destroys", { tags: ["lifecycle"] }, () =>
    runLifecycle(Resource, prefix, example),
  );
}

/** Runs the same deployment workflows against the provider client or a fake HTTP API. */
export async function runLifecycle<Config>(
  Resource: Constructor<Config>,
  prefix: string,
  example: Example<NoInfer<Config>>,
) {
  if (!/^ne2e-[a-z0-9-]+$/.test(prefix)) {
    throw new Error("Expected an ne2e- run prefix");
  }
  const scope = { app: prefix, stage: "e2e" };
  const declare = async (config: Config) => {
    const { resources } = await collectResourceGraph(
      () => new Resource("subject", { config }),
      { scope },
    );
    const resource = resources[0]!;
    if (resources.length !== 1 || !resource.read || resource.find) {
      throw new Error(
        "Use a single readable resource that cannot take over another instance",
      );
    }
    return resource;
  };
  const initial = await declare(example.config);
  const changed = await declare(example.changed);
  const dir = mkdtempSync(join(tmpdir(), prefix + "-"));
  const runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: join(dir, "state.db"),
  });
  let execution = 0;
  let takenOver = false;
  const observed = new Map<string, () => Promise<{}>>();
  const absent = async (read: () => Promise<{}>) => {
    await expect(read()).rejects.toSatisfy(ResourceNotFoundError.is);
  };
  // Reads can deliberately omit fixed inputs so that a provider rewrite
  // cannot trigger a destructive replacement. Always verify the mutable ones.
  function observable(resource: BaseResource, config: Config) {
    return Object.fromEntries(
      Object.entries(config as object).filter(([name]) => {
        const item = resource.schema[name];
        return item?.propertyType === "param" && !item.immutable;
      }),
    );
  }

  async function deploy(
    resource: BaseResource,
    config: Config,
    decision: string,
  ) {
    const decisions: string[] = [];
    const emit: ReconcilerEventEmitter = (event) => {
      if (event.event === "reconciler.deploy.decision") {
        decisions.push(event.decision);
      }
      if (
        event.event === "reconciler.operation.lifecycle" &&
        event.reason === "taken-over"
      ) {
        takenOver = true;
      }
    };
    await runHoldingDeployment({
      workflowId: "deploy",
      executionId: `deploy-${++execution}`,
      resources: [resource],
      runtime,
      emit,
    });
    const record = await runtime.state.get(resource.id);
    if (!record) throw new Error("Deploy did not record the resource");
    const key = resource.keyOf(record.output);
    const read = () => resource.read!(key, undefined, record.params);
    observed.set(JSON.stringify(key), read);
    expect(takenOver).toBe(false);
    expect(decisions).toEqual([decision]);
    expect(await read()).toMatchObject(observable(resource, config));
    return { key, read };
  }

  async function exercise() {
    const created = await deploy(initial, example.config, "create");
    const same = await deploy(
      await declare(example.config),
      example.config,
      "noop",
    );
    expect(same.key).toEqual(created.key);
    const updated = await deploy(changed, example.changed, "update");
    expect(updated.key).toEqual(created.key);
    if (example.drift) {
      const drifted = await declare(example.drift);
      const params = await drifted.getParams();
      if (!changed.update) {
        throw new Error("Drift repair needs an update operation");
      }
      await changed.update(
        updated.key,
        example.drift,
        params,
        getOperationState(changed),
      );
      expect(await updated.read()).toMatchObject(
        observable(changed, example.drift),
      );
      await deploy(
        await declare(example.changed),
        example.changed,
        "drift-update",
      );
    }
    if (example.recreate !== false) {
      await changed.delete(updated.key, getOperationState(changed));
      await absent(updated.read);
      await deploy(
        await declare(example.changed),
        example.changed,
        "drift-recreate",
      );
    }
  }

  async function cleanup() {
    try {
      if (takenOver) {
        throw new Error(
          "Refusing to destroy an instance the test did not create",
        );
      }
      await runHoldingDeployment({
        workflowId: "destroy",
        executionId: "destroy",
        resources: [initial],
        runtime,
        params: { approval: "all" },
      });
      expect(await runtime.state.values()).toHaveLength(0);
      for (const read of observed.values()) {
        await absent(read);
      }
    } catch (error) {
      throw new Error(`Cleanup failed for ${prefix}. Check ${dir}.`, {
        cause: error,
      });
    } finally {
      runtime.close();
    }
    rmSync(dir, { recursive: true });
  }

  try {
    await exercise();
  } finally {
    await cleanup();
  }
}
