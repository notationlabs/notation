import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fs } from "@notation/std/resources";

export const example = (prefix: string) => {
  const sourceFilePath = join(tmpdir(), `${prefix}-layer.js`);
  writeFileSync(sourceFilePath, "export const answer = 42;\n");
  const config = {
    LayerName: `${prefix}-layer`,
    Description: "one",
    CompatibleRuntimes: ["nodejs22.x" as const],
  };
  return {
    dependencies: {
      zipFile: new fs.Zip("archive", { config: { sourceFilePath } }),
    },
    config,
    changed: { ...config, Description: "two" },
  };
};
