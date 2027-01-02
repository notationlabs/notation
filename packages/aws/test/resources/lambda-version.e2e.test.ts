import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { collectResourceGraph } from "@notation/resource";
import { fs } from "@notation/std/resources";
import {
  LambdaFunction,
  LambdaIamRole,
  LambdaVersion,
} from "src/resources/lambda";
import { lambdaClient } from "src/resources/utils/aws-clients";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, functionsWithPrefix, runPrefix } from "../e2e";
import { example } from "./lambda-version.example";

// Nothing invokes the functions, as that would make a log group.
describeE2e("LambdaVersion", () => {
  testLifecycle(LambdaVersion, runPrefix, example);

  it("publishes each change once, and keeps the older versions", async () => {
    const app = `${runPrefix}-history`;
    const scope = { app, stage: "e2e" };
    const dir = mkdtempSync(join(tmpdir(), `${runPrefix}-`));
    const runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(dir, "state.db"),
    });
    const sourceFilePath = join(dir, "index.js");
    const run = async (
      workflowId: "deploy" | "destroy",
      code: string,
      versions: string[],
    ) => {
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
          for (const id of versions) {
            new LambdaVersion(id, {
              config: {
                FunctionName: fn.outputRef("FunctionName"),
                Description: id,
              },
            });
          }
        },
        { scope },
      );
      const options = {
        executionId: crypto.randomUUID(),
        resources,
        runtime,
        params: { approval: "all" as const },
      };
      await (workflowId === "deploy"
        ? runHoldingDeployment({ ...options, workflowId })
        : runHoldingDeployment({ ...options, workflowId }));
    };
    const functionName = async () => {
      const names = await functionsWithPrefix(app);
      expect(names).toHaveLength(1);
      return names[0]!;
    };
    const published = async () => {
      const { Versions } = await lambdaClient().listVersionsByFunction({
        FunctionName: await functionName(),
      });
      return Versions.filter(({ Version }) => Version !== "$LATEST").map(
        ({ Version, Description }) => `${Version} ${Description}`,
      );
    };

    try {
      await run("deploy", "one", ["first"]);
      expect(await published()).toEqual(["1 first"]);
      await run("deploy", "one", ["first"]);
      expect(await published()).toEqual(["1 first"]);

      await run("deploy", "two", ["first", "second"]);
      expect(await published()).toEqual(["1 first", "2 second"]);

      // Nothing changed since version 2, so Lambda returns that version.
      await expect(
        run("deploy", "two", ["first", "second", "third"]),
      ).rejects.toThrow("already published as version 2");

      await run("deploy", "two", ["second"]);
      expect(await published()).toEqual(["2 second"]);

      // Someone deletes the version, so deploy publishes another one.
      await lambdaClient().deleteFunction({
        FunctionName: await functionName(),
        Qualifier: "2",
      });
      await run("deploy", "two", ["second"]);
      expect(await published()).toEqual(["3 second"]);
    } finally {
      await run("destroy", "two", ["second"]);
      expect(await runtime.state.values()).toHaveLength(0);
      runtime.close();
    }
    expect(await functionsWithPrefix(app)).toEqual([]);
    rmSync(dir, { recursive: true });
  });
});
