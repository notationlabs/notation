import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fs } from "@notation/std/resources";
import { LambdaFunction, LambdaIamRole } from "src/resources/lambda";

export const example = (prefix: string) => {
  const sourceFilePath = join(tmpdir(), `${prefix}-version.js`);
  writeFileSync(sourceFilePath, "exports.handler = async () => 42;\n");
  // Deploy names the role and the function after the app, which is the prefix.
  const fn = new LambdaFunction("fn", {
    config: { Runtime: "nodejs22.x", Handler: `${prefix}-version.handler` },
    dependencies: {
      role: new LambdaIamRole("role"),
      zipFile: new fs.Zip("archive", { config: { sourceFilePath } }),
    },
  });
  const config = { FunctionName: fn.outputRef("FunctionName") };
  return {
    config: { ...config, Description: "one" },
    changed: { ...config, Description: "two" },
    refusesReplace: "Declare another LambdaVersion",
  };
};
