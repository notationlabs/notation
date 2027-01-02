import { IAMGroup } from "src/resources/iam";

export const example = (prefix: string) => {
  const group = new IAMGroup("group", {
    config: { GroupName: `${prefix}-group` },
  });
  const allow = (...Action: string[]) => ({
    GroupName: group.outputRef("GroupName"),
    PolicyName: `${prefix}-policy`,
    PolicyDocument: {
      Version: "2012-10-17" as const,
      Statement: [
        {
          Effect: "Allow" as const,
          Action,
          Resource: group.outputRef("Arn"),
        },
      ],
    },
  });
  return {
    config: allow("iam:GetGroup"),
    changed: allow("iam:GetGroup", "iam:ListGroupPolicies"),
    drift: allow("iam:ListGroupPolicies"),
  };
};
