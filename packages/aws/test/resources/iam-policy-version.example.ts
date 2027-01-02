import { IAMPolicy } from "src/resources/iam";
import { deny, denyPolicy } from "./iam-deny-policy";

export const example = (prefix: string) => {
  const policy = new IAMPolicy("policy", {
    config: denyPolicy(`${prefix}-policy`),
  });
  const PolicyArn = policy.outputRef("Arn");
  return {
    config: { PolicyArn, PolicyDocument: JSON.stringify(deny("iam:GetRole")) },
    changed: {
      PolicyArn,
      PolicyDocument: JSON.stringify(deny("iam:GetGroup")),
    },
  };
};
