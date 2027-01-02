import { LambdaIamRole } from "src/resources/lambda/lambda-role";

export const example = (prefix: string) => {
  const first = new LambdaIamRole("first-role");
  const second = new LambdaIamRole("second-role");
  const config = {
    InstanceProfileName: `${prefix}-profile`,
    Path: "/ne2e/",
    RoleName: first.outputRef("RoleName"),
    Tags: { run: prefix, stage: "one" },
  };
  const changed = {
    ...config,
    RoleName: second.outputRef("RoleName"),
    Tags: { run: prefix },
  };
  return {
    // Each deploy declares both roles, whichever the profile has.
    dependencies: { first, second },
    config,
    changed,
    drift: { ...config, Tags: { run: prefix, added: "outside" } },
  };
};
