import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fs } from "@notation/std/resources";
import { getAwsAccountId } from "src/resources/context";
import { LambdaLayerVersion } from "src/resources/lambda";

const account = await getAwsAccountId();

export const example = (prefix: string) => {
  const sourceFilePath = join(tmpdir(), `${prefix}-layer.js`);
  writeFileSync(sourceFilePath, "export const answer = 42;\n");
  const layer = new LambdaLayerVersion("layer", {
    config: { LayerName: `${prefix}-layer` },
    dependencies: {
      zipFile: new fs.Zip("archive", { config: { sourceFilePath } }),
    },
  });
  const config = {
    LayerName: layer.outputRef("LayerName"),
    VersionNumber: layer.outputRef("Version"),
    StatementId: "one",
    // The account that owns the layer, so that the test shares it with nobody.
    Principal: account,
  };
  return {
    config,
    changed: { ...config, StatementId: "two" },
    refusesReplace: "Replacing this LambdaLayerVersionPermission",
  };
};
