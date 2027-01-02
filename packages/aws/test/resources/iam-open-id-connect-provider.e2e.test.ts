import { it } from "vitest";
import { IAMOpenIdConnectProvider } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./iam-open-id-connect-provider.example";
import { expectReplaceRefused } from "./live-deployment";

describeE2e("IAMOpenIdConnectProvider", () => {
  testLifecycle(IAMOpenIdConnectProvider, runPrefix, example);

  it("refuses to be replaced", async () => {
    const prefix = `${runPrefix}-keep`;
    const { config } = example(prefix);
    await expectReplaceRefused({
      prefix,
      before: () => new IAMOpenIdConnectProvider("subject", { config }),
      after: () =>
        new IAMOpenIdConnectProvider("subject", {
          config: { ...config, Url: `${config.Url}-two` },
        }),
      refusal: "Replacing this IAMOpenIdConnectProvider would delete",
    });
  });
});
