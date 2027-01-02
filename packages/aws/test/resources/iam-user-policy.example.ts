import { IAMUser } from "src/resources/iam";

// Each policy only denies, so the user never gets a permission.
export const example = (prefix: string) => {
  const user = new IAMUser("user", {
    config: { UserName: `${prefix}-user` },
  });
  const deny = (...Action: string[]) => ({
    UserName: user.outputRef("UserName"),
    PolicyName: `${prefix}-policy`,
    PolicyDocument: {
      Version: "2012-10-17" as const,
      Statement: [{ Effect: "Deny" as const, Action, Resource: "*" }],
    },
  });
  return {
    config: deny("iam:GetUser"),
    changed: deny("iam:GetUser", "iam:ListUserPolicies"),
    drift: deny("iam:ListUserPolicies"),
  };
};
