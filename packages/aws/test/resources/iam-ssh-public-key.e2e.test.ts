import { it } from "vitest";
import { IAMSSHPublicKey, IAMUser } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example, sshPublicKey } from "./iam-ssh-public-key.example";
import { expectReplaceRefused } from "./live-deployment";

describeE2e("IAMSSHPublicKey", () => {
  testLifecycle(IAMSSHPublicKey, runPrefix, example);

  it("refuses to be replaced", async () => {
    const prefix = `${runPrefix}-keep`;
    const declare = (owner: "one" | "two") => () => {
      const users = {
        one: new IAMUser("one", { config: { UserName: `${prefix}-one` } }),
        two: new IAMUser("two", { config: { UserName: `${prefix}-two` } }),
      };
      const UserName = users[owner].outputRef("UserName");
      return new IAMSSHPublicKey("subject", {
        config: { UserName, SSHPublicKeyBody: sshPublicKey },
      });
    };
    await expectReplaceRefused({
      prefix,
      before: declare("one"),
      after: declare("two"),
      refusal: "Replacing this IAMSSHPublicKey would delete",
    });
  });
});
