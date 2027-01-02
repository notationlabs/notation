import { it } from "vitest";
import { IAMSamlProvider } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./iam-saml-provider.example";
import { expectReplaceRefused } from "./live-deployment";

describeE2e("IAMSamlProvider", () => {
  testLifecycle(IAMSamlProvider, runPrefix, example);

  it("refuses to be replaced", async () => {
    const prefix = `${runPrefix}-keep`;
    const { config } = example(prefix);
    await expectReplaceRefused({
      prefix,
      before: () => new IAMSamlProvider("subject", { config }),
      after: () =>
        new IAMSamlProvider("subject", {
          config: { ...config, Name: `${config.Name}-two` },
        }),
      refusal: "Replacing this IAMSamlProvider would delete",
    });
  });
});
