import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { PagesProject } from "src/resources/pages";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over,
// update or refuse a project outside the operations.

type Config = ConstructorParameters<typeof PagesProject>[1]["config"];

const scope = { app: "shop", stage: "dev" };

let runtime: NodeDurableRuntime;
/** The projects of the fake account, by name. */
let projects: Map<string, any>;
let executions: number;

/** Merges as Cloudflare's PATCH does, which keeps what the request leaves out. */
function merge(target: any, source: any): any {
  for (const [key, value] of Object.entries(source)) {
    const nested = value && typeof value === "object" && !Array.isArray(value);
    target[key] = nested ? merge(target[key] ?? {}, value) : value;
  }
  return target;
}

/** The project as Cloudflare returns it, with empty secrets and its defaults. */
function answer(project: any) {
  const result = structuredClone(project);
  for (const name of ["preview", "production"]) {
    const config = ((result.deployment_configs ??= {})[name] ??= {});
    config.fail_open ??= true;
    for (const variable of Object.values<any>(config.env_vars ?? {})) {
      if (variable.type === "secret_text") variable.value = "";
    }
  }
  return ok(result);
}

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  projects = new Map();
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const json = body ? JSON.parse(body as string) : undefined;
    const name =
      new URL(url).pathname.split("/pages/projects/")[1] ?? json.name;
    if (method === "POST") {
      projects.set(name, { id: "id-1", subdomain: `${name}.pages.dev` });
    }
    const project = projects.get(name);
    if (!project) return fail(404, 8000007, "Project not found.");
    if (method === "DELETE") {
      projects.delete(name);
      return ok();
    }
    return answer(merge(project, json ?? {}));
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(workflowId: "deploy" | "destroy", config: Config) {
  const { resources } = await collectResourceGraph(
    () => {
      new PagesProject("project:shop", { config });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([PagesProject]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({
        ...options,
        workflowId,
        params: { approval: "all" },
      }));
}

const sent = (method: string) =>
  calls
    .filter((call) => call.method === method)
    .map((call) => call.body && JSON.parse(call.body as string));

const base = { ProjectName: "shop", ProductionBranch: "main" };
const withVariables = (env_vars: Record<string, [string, string]>): Config => ({
  ...base,
  DeploymentConfigs: {
    production: {
      env_vars: Object.fromEntries(
        Object.entries(env_vars).map(([name, [type, value]]) => [
          name,
          { type: type as "plain_text" | "secret_text", value },
        ]),
      ),
    },
  },
});

it("sees no drift in secrets, defaults and settings that the config doesn't have", async () => {
  const config = withVariables({ KEY: ["secret_text", "hidden"] });
  await run("deploy", config);
  projects.get("shop").deployment_configs.production.env_vars.THEIRS = {
    type: "secret_text",
    value: "theirs",
  };

  await run("deploy", config);

  expect(sent("PATCH")).toEqual([]);
});

it("restores a secret that was deleted outside deploy", async () => {
  const config = withVariables({ KEY: ["secret_text", "hidden"] });
  await run("deploy", config);
  delete projects.get("shop").deployment_configs.production.env_vars.KEY;

  await run("deploy", config);

  expect(
    projects.get("shop").deployment_configs.production.env_vars.KEY.value,
  ).toBe("hidden");
});

it("keeps the configured version of a retired build image that Cloudflare upgraded", async () => {
  const config: Config = {
    ...base,
    DeploymentConfigs: { production: { build_image_major_version: 1 } },
  };
  await run("deploy", config);
  merge(projects.get("shop"), {
    build_image_auto_upgrade: { from_version: 1, to_version: 3 },
    deployment_configs: { production: { build_image_major_version: 3 } },
  });

  await run("deploy", config);

  expect(sent("PATCH")).toEqual([]);
});

it("refuses to remove a setting, and names it", async () => {
  await run(
    "deploy",
    withVariables({ A: ["plain_text", "1"], B: ["plain_text", "2"] }),
  );

  await expect(
    run("deploy", withVariables({ A: ["plain_text", "1"] })),
  ).rejects.toThrow("DeploymentConfigs.production.env_vars.B can't be removed");
  await expect(run("deploy", base)).rejects.toThrow(
    "DeploymentConfigs can't be removed",
  );
  expect(sent("PATCH")).toEqual([]);
});

it("refuses a new name, and keeps the project", async () => {
  await run("deploy", base);

  await expect(
    run("deploy", { ...base, ProjectName: "other" }),
  ).rejects.toThrow("can't rename the Pages project shop");
  expect([...projects.keys()]).toEqual(["shop"]);
});

it("doesn't take over or delete a project that it didn't create", async () => {
  projects.set("shop", { id: "theirs", subdomain: "shop.pages.dev" });

  await expect(run("deploy", base)).rejects.toThrow(
    "already has a Pages project named shop",
  );
  await run("destroy", base);

  expect(sent("POST")).toEqual([]);
  expect([...projects.keys()]).toEqual(["shop"]);
});

it("deletes the project on destroy", async () => {
  await run("deploy", base);
  await run("destroy", base);

  expect([...projects.keys()]).toEqual([]);
});

it("leaves a credential that the project already has out of an update", async () => {
  await run("deploy", withVariables({ KEY: ["secret_text", "hidden"] }));
  const project = new PagesProject("project:shop", { config: base });
  const key = { AccountId: "account", ProjectName: "shop" };
  const params = {
    ...base,
    ...key,
    DeploymentConfigs: {
      production: {
        env_vars: {
          A: { type: "plain_text" as const, value: "1" },
          // An update receives `undefined` in place of such a credential.
          KEY: {
            type: "secret_text" as const,
            value: undefined as unknown as string,
          },
        },
      },
    },
  };

  await project.update!(key, params, params, params as any);

  expect(sent("PATCH")[0].deployment_configs.production.env_vars).toEqual({
    A: { type: "plain_text", value: "1" },
  });
  expect(
    projects.get("shop").deployment_configs.production.env_vars.KEY.value,
  ).toBe("hidden");
});
