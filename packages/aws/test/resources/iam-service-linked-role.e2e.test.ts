import { it } from "vitest";
import { IAMServiceLinkedRole } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./iam-service-linked-role.example";
import { expectReplaceRefused } from "./live-deployment";

describeE2e("IAMServiceLinkedRole", () => {
  testLifecycle(IAMServiceLinkedRole, runPrefix, example);

  it("refuses to be replaced", async () => {
    const prefix = `${runPrefix}-keep`;
    const { config } = example(prefix);
    await expectReplaceRefused({
      prefix,
      before: () => new IAMServiceLinkedRole("subject", { config }),
      after: () =>
        new IAMServiceLinkedRole("subject", {
          config: { ...config, CustomSuffix: `${prefix}-two` },
        }),
      refusal: "Replacing this IAMServiceLinkedRole would delete",
    });
  });
});
