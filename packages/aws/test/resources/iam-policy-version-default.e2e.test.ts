import { expect, it } from "vitest";
import type { BaseResource } from "@notation/resource";
import { IAMPolicy, IAMPolicyVersion } from "src/resources/iam";
import { iamClient } from "src/resources/utils/aws-clients";
import { describeE2e, runPrefix } from "../e2e";
import { deny, denyPolicy } from "./iam-deny-policy";
import { withDeployment } from "./live-deployment";

const refusal = "Make another version of the policy the default first";

describeE2e("IAMPolicyVersion that someone made the default", () => {
  it("isn't replaced or deleted", async () => {
    const declarePolicy = () =>
      new IAMPolicy("policy", { config: denyPolicy(`${runPrefix}-policy`) });

    // Another deployment has the policy. In the same one, deploy would make the
    // version of the IAMPolicy the default again.
    await withDeployment(runPrefix, declarePolicy, async (owner) => {
      let policy!: BaseResource;
      await owner.deploy(() => (policy = declarePolicy()));
      const PolicyArn = (await owner.key(policy)).Arn!;
      const iam = iamClient();
      const setDefault = (VersionId: string) =>
        iam.setDefaultPolicyVersion({ PolicyArn, VersionId });
      const versions = async () =>
        (await iam.listPolicyVersions({ PolicyArn })).Versions.map(
          ({ VersionId }) => VersionId,
        ).sort();
      const declare = (action: string) =>
        new IAMPolicyVersion("version", {
          config: { PolicyArn, PolicyDocument: JSON.stringify(deny(action)) },
        });

      await withDeployment(
        `${runPrefix}-version`,
        () => declare("iam:GetRole"),
        async ({ deploy }) => {
          await deploy(() => declare("iam:GetRole"));
          await setDefault("v2");
          try {
            await expect(deploy(() => declare("iam:GetGroup"))).rejects.toThrow(
              refusal,
            );
            await expect(deploy(() => {})).rejects.toThrow(refusal);
            expect(await versions()).toEqual(["v1", "v2"]);
          } finally {
            await setDefault("v1");
          }
          await deploy(() => declare("iam:GetGroup"));
          expect(await versions()).toEqual(["v1", "v3"]);
        },
      );
      expect(await versions()).toEqual(["v1"]);
    });
  });
});
