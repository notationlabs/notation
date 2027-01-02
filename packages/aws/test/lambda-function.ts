import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fs } from "@notation/std/resources";
import { LambdaFunction, LambdaIamRole } from "src/resources/lambda";

/**
 * Declares a function and its role. Deploy names both after the app, which is
 * the prefix. Nothing may invoke the function, as that would make a log group.
 */
export function lambdaFunction(prefix: string) {
  const sourceFilePath = join(tmpdir(), `${prefix}-fn.js`);
  writeFileSync(sourceFilePath, "exports.handler = async () => 42;\n");
  const role = new LambdaIamRole("role");
  const fn = new LambdaFunction("fn", {
    config: { Runtime: "nodejs22.x", Handler: `${prefix}-fn.handler` },
    dependencies: {
      role,
      zipFile: new fs.Zip("archive", { config: { sourceFilePath } }),
    },
  });
  return { role, fn };
}
