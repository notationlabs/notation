import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createPlan, createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { fs } from "@notation/std/resources";
import { getAwsAccountId } from "src/resources/context";
import {
  LambdaAlias,
  LambdaFunction,
  LambdaFunctionEventInvokeConfig,
  LambdaFunctionUrl,
  LambdaIamRole,
  LambdaVersion,
} from "src/resources/lambda";
import { lambdaClient } from "src/resources/utils/aws-clients";
import {
  describeE2e,
  functionsWithPrefix,
  region,
  rolesWithPrefix,
  runPrefix,
} from "../e2e";

type Release = {
  code: string;
  versions: string[];
  alias: {
    Name?: string;
    /** The ID of a version in `versions`, or `$LATEST`. */
    version: string;
    Description?: string;
    RoutingConfig?: { AdditionalVersionWeights: Record<string, number> };
  };
  Cors?: { AllowOrigins: string[] };
};

// Nothing invokes the function, as that would make a log group.
describeE2e("A release of a Lambda function", () => {
  it("moves traffic to a new version, and keeps the alias and its URL", async () => {
    const scope = { app: runPrefix, stage: "e2e" };
    const dir = mkdtempSync(join(tmpdir(), `${runPrefix}-`));
    const runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(dir, "state.db"),
    });
    const sourceFilePath = join(dir, "index.js");
    const declare = async ({
      code,
      versions,
      alias: { version, ...alias },
      Cors,
    }: Release) => {
      writeFileSync(sourceFilePath, `exports.handler = async () => "${code}";`);
      const { resources } = await collectResourceGraph(
        () => {
          const fn = new LambdaFunction("fn", {
            config: {
              Runtime: "nodejs22.x",
              Handler: "index.handler",
            },
            dependencies: {
              role: new LambdaIamRole("role"),
              zipFile: new fs.Zip("archive", { config: { sourceFilePath } }),
            },
          });
          const FunctionName = fn.outputRef("FunctionName");
          const published = new Map(
            versions.map((id) => [
              id,
              new LambdaVersion(id, {
                config: { FunctionName, Description: id },
              }),
            ]),
          );
          const live = new LambdaAlias("live", {
            config: {
              Name: "live",
              ...alias,
              FunctionName,
              FunctionVersion:
                published.get(version)?.outputRef("Version") ?? version,
            },
          });
          const ofAlias = {
            FunctionName: live.outputRef("FunctionName"),
            Qualifier: live.outputRef("Name"),
          };
          new LambdaFunctionUrl("url", {
            // Nobody else can call the URL. Never use NONE here.
            config: { ...ofAlias, AuthType: "AWS_IAM", Cors },
          });
          // Lambda refuses a request without any setting.
          new LambdaFunctionEventInvokeConfig("async", { config: ofAlias });
        },
        { scope },
      );
      return resources;
    };
    const run = async (workflowId: "deploy" | "destroy", release: Release) => {
      const options = {
        executionId: crypto.randomUUID(),
        resources: await declare(release),
        runtime,
        params: { approval: "all" as const },
      };
      await (workflowId === "deploy"
        ? runHoldingDeployment({ ...options, workflowId })
        : runHoldingDeployment({ ...options, workflowId }));
    };
    const lambda = lambdaClient();
    const read = async () => {
      const [FunctionName] = await functionsWithPrefix(runPrefix);
      const key = { FunctionName: FunctionName! };
      const ofAlias = { ...key, Qualifier: "live" };
      const [alias, url, async] = await Promise.all([
        lambda.getAlias({ ...key, Name: "live" }),
        lambda.getFunctionUrlConfig(ofAlias),
        lambda.getFunctionEventInvokeConfig(ofAlias),
      ]);
      return { alias, url, async };
    };

    const first: Release = {
      code: "one",
      versions: ["first"],
      alias: { version: "first", Description: "First release" },
      Cors: { AllowOrigins: ["https://shop.example.com"] },
    };
    // A weight names its version by number, so the version is deployed before.
    const published = {
      ...first,
      code: "two",
      versions: ["first", "second"],
    };
    const shifting: Release = {
      ...published,
      alias: {
        ...first.alias,
        RoutingConfig: { AdditionalVersionWeights: { "2": 0.1 } },
      },
    };
    const done: Release = {
      ...published,
      alias: { version: "second" },
      Cors: undefined,
    };
    let last = first;
    const deploy = (release: Release) => run("deploy", (last = release));

    try {
      await deploy(first);
      const { url, async } = await read();
      expect(async).toMatchObject({
        MaximumRetryAttempts: 2,
        MaximumEventAgeInSeconds: 21_600,
      });
      // A request without a signature never reaches the function.
      expect((await fetch(url.FunctionUrl)).status).toBe(403);

      await deploy(published);
      expect((await read()).alias.FunctionVersion).toBe("1");

      await deploy(shifting);
      const shifted = await read();
      expect(shifted.alias).toMatchObject({
        FunctionVersion: "1",
        RoutingConfig: { AdditionalVersionWeights: { "2": 0.1 } },
      });
      // Each update gives the alias a new revision, also one without a change.
      await deploy(shifting);
      expect((await read()).alias.RevisionId).toBe(shifted.alias.RevisionId);

      await deploy(done);
      const released = await read();
      expect(released.alias).toMatchObject({
        FunctionVersion: "2",
        Description: "",
      });
      expect(released.alias.RoutingConfig).toBeUndefined();
      expect(released.url.Cors).toBeUndefined();
      expect(released.url.FunctionUrl).toBe(url.FunctionUrl);

      await expect(
        run("deploy", { ...done, alias: { ...done.alias, Name: "next" } }),
      ).rejects.toThrow("would cut off its callers");
      // A new function has a new name, so the alias would move to it. Without
      // the versions, which refuse that too, the error is that of the alias.
      const resources = await declare({
        ...done,
        versions: [],
        alias: { version: "$LATEST" },
      });
      const fn = resources.find((each) => each instanceof LambdaFunction)!;
      await expect(
        createPlan({
          aws: async () => ({
            region: () => region!,
            accountId: getAwsAccountId,
          }),
          ...scope,
          resources,
          registry: createResourceRegistry([]),
          state: runtime.state,
          deploymentId: runtime.state.deploymentId,
          emit: () => {},
          overrides: { replace: [{ id: fn.id }] },
        }),
      ).rejects.toThrow("Replacing this LambdaAlias would cut off its callers");

      const kept = await read();
      expect(kept.alias.RevisionId).toBe(released.alias.RevisionId);
      expect(kept.url.FunctionUrl).toBe(url.FunctionUrl);
    } finally {
      await run("destroy", last);
      expect(await runtime.state.values()).toHaveLength(0);
      runtime.close();
    }
    expect(await functionsWithPrefix(runPrefix)).toEqual([]);
    expect(await rolesWithPrefix(runPrefix)).toEqual([]);
    rmSync(dir, { recursive: true });
  });
});
