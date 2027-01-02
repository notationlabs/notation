import { it } from "vitest";
import { IAMRole } from "src/resources/iam";
import { describeE2e, runPrefix } from "../e2e";
import { expectConflict } from "./conflict";
import { example } from "./iam-role.example";

describeE2e("IAMRole with a name that is taken", () => {
  it("refuses to create it and leaves the other one unchanged", async () => {
    const { config, changed } = example(runPrefix);
    await expectConflict({
      prefix: runPrefix,
      first: () => new IAMRole("first", { config }),
      second: () => new IAMRole("second", { config: changed }),
    });
  });
});
