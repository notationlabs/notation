import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { expect, it } from "vitest";
import { glueClient } from "src/resources/glue/client";
import { describeE2e, region, runPrefix, useProject } from "../e2e";

describeE2e("An update of a GlueDatabase", () => {
  const project = useProject();
  const Name = `${runPrefix}_unset`.replaceAll("-", "_");

  const deploy = async (config: object) => {
    const sts = new STSClient({ region });
    const { Account } = await sts.send(new GetCallerIdentityCommand({}));
    project.write(
      "infra/main.ts",
      `import { GlueDatabase } from "@notation/aws/resources/glue";

export const database = new GlueDatabase("database", {
  config: ${JSON.stringify({ CatalogId: Account, Name, ...config })},
});
`,
    );
    await project.notation("deploy");
    const { Database } = await glueClient().getDatabase({ Name });
    const { Description, LocationUri, Parameters } = Database!;
    return { Description, LocationUri, Parameters };
  };

  it("keeps what someone else set, and removes what the config had", async () => {
    await deploy({ Description: "one", LocationUri: "s3://example-bucket/a" });

    const Parameters = { team: "data" };
    await glueClient().updateDatabase({
      Name,
      DatabaseInput: {
        Name,
        Description: "one",
        LocationUri: "s3://example-bucket/a",
        Parameters,
      },
    });

    expect(await deploy({ Description: "two" })).toEqual({
      Description: "two",
      LocationUri: undefined,
      Parameters,
    });
  });
});
