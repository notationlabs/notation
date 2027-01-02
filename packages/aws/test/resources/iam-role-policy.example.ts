import { LambdaIamRole } from "src/resources/lambda";

export const example = (_prefix: string) => {
  // Deploy names the role after the app, which is the prefix.
  const role = new LambdaIamRole("role");
  const deny = (...Action: string[]) => ({
    RoleName: role.outputRef("RoleName"),
    PolicyName: "ne2e-policy",
    PolicyDocument: {
      Version: "2012-10-17" as const,
      Statement: [
        { Effect: "Deny" as const, Action, Resource: role.outputRef("Arn") },
      ],
    },
  });
  return {
    config: deny("iam:GetRole"),
    changed: deny("iam:GetRole", "iam:ListRolePolicies"),
    drift: deny("iam:ListRolePolicies"),
  };
};
